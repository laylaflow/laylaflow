/**
 * SCIM 2.0 (RFC 7643/7644) user provisioning, so an identity provider (Okta, Entra ID, OneLogin...) can create,
 * deactivate and remove people in one organization.
 *
 * Deliberately narrow:
 *  - SCIM only ever manages plain `member` accounts. Owners and admins can be read but never changed through SCIM,
 *    so a compromised provider token cannot take over or lock out the people who administer the organization.
 *  - New users are always created as `member` (least privilege). Roles are set in LaylaFlow.
 *  - "Deactivate" suspends the member (reversible, keeps their work). Only DELETE removes them.
 *  - Every state change goes through the same database functions the app uses (seat limits, last-owner rules, actor checks).
 */
import { createHash, randomBytes } from 'node:crypto'

export const SCIM_USER_SCHEMA = 'urn:ietf:params:scim:schemas:core:2.0:User'
export const SCIM_LIST_SCHEMA = 'urn:ietf:params:scim:api:messages:2.0:ListResponse'
export const SCIM_ERROR_SCHEMA = 'urn:ietf:params:scim:api:messages:2.0:Error'
export const SCIM_PATCH_SCHEMA = 'urn:ietf:params:scim:api:messages:2.0:PatchOp'
export const SCIM_CONTENT_TYPE = 'application/scim+json'
export const SCIM_TOKEN_PATTERN = /^lf_scim_[A-Za-z0-9_-]{43}$/
export const SCIM_MAX_PAGE = 100
export const SCIM_RATE_PER_MINUTE = 300
export const SCIM_MAX_BODY_BYTES = 64 * 1024

export interface ScimMember {
  id: string
  userId: string | null
  email: string
  role: 'owner' | 'admin' | 'member'
  status: 'active' | 'invited' | 'suspended'
  displayName: string | null
  createdAt: string
  updatedAt: string
}

export interface ScimTokenRow { id: string; orgId: string; createdBy: string; revokedAt: string | null }

/** Everything the protocol layer needs from the outside world, so it can be tested without a database. */
export interface ScimStore {
  findToken(hash: string): Promise<ScimTokenRow | null>
  /** Is this person still an active owner or admin of the organization? */
  isManager(orgId: string, userId: string): Promise<boolean>
  touchToken(id: string): Promise<void>
  list(orgId: string, opts: { email?: string; offset: number; limit: number }): Promise<{ members: ScimMember[]; total: number }>
  get(orgId: string, id: string): Promise<ScimMember | null>
  findByEmail(orgId: string, email: string): Promise<ScimMember | null>
  /** Always creates a plain member. Throws Error with the database's message on rule violations. */
  invite(orgId: string, actorId: string, email: string): Promise<ScimMember>
  setStatus(orgId: string, actorId: string, userId: string, action: 'suspend' | 'reactivate'): Promise<void>
  remove(orgId: string, actorId: string, member: ScimMember): Promise<void>
  audit(orgId: string, actorId: string, action: 'created' | 'suspended' | 'reactivated' | 'removed', member: ScimMember): Promise<void>
  rateLimit(key: string): Promise<boolean>
}

export interface ScimDeps { store: ScimStore; baseUrl: string }

// ---------- tokens ----------
export function generateScimToken(): { token: string; hash: string; prefix: string } {
  const token = `lf_scim_${randomBytes(32).toString('base64url')}`
  return { token, hash: hashScimToken(token), prefix: token.slice(0, 16) }
}
export const hashScimToken = (token: string) => createHash('sha256').update(token).digest('hex')

// ---------- responses ----------
function scimJson(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': SCIM_CONTENT_TYPE, 'Cache-Control': 'no-store', ...headers } })
}
export function scimError(status: number, detail: string, scimType?: string, headers: Record<string, string> = {}): Response {
  return scimJson({ schemas: [SCIM_ERROR_SCHEMA], status: String(status), ...(scimType ? { scimType } : {}), detail }, status, headers)
}

export function toScimUser(m: ScimMember, baseUrl: string) {
  return {
    schemas: [SCIM_USER_SCHEMA],
    id: m.id,
    userName: m.email,
    ...(m.displayName ? { displayName: m.displayName, name: { formatted: m.displayName } } : {}),
    emails: [{ value: m.email, primary: true }],
    active: m.status !== 'suspended',
    meta: { resourceType: 'User', created: m.createdAt, lastModified: m.updatedAt, location: `${baseUrl}/api/scim/v2/Users/${encodeURIComponent(m.id)}` },
  }
}

// ---------- input parsing ----------
const EMAIL = /^[^\s@]{1,64}@[^\s@]+\.[^\s@]{2,}$/

export function normalizeEmail(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const email = value.trim().toLowerCase()
  return email.length <= 254 && EMAIL.test(email) ? email : null
}

/** Supports the one filter every provider uses to look a person up: `userName eq "x"` (or emails.value eq "x"). */
export function parseFilter(filter: string | null): { ok: true; email?: string } | { ok: false } {
  if (!filter) return { ok: true }
  const m = /^\s*(userName|emails\.value)\s+eq\s+"([^"\\]{1,254})"\s*$/i.exec(filter)
  if (!m) return { ok: false }
  const email = normalizeEmail(m[2])
  // A well-formed filter for a value that cannot be an address matches nobody.
  return { ok: true, email: email ?? '\u0000' }
}

/** Providers send booleans as true/false, "True"/"False" or "true"/"false". */
export function parseActive(value: unknown): boolean | undefined {
  if (typeof value === 'boolean') return value
  if (typeof value === 'string') { const v = value.trim().toLowerCase(); if (v === 'true') return true; if (v === 'false') return false }
  return undefined
}

/** Finds the `active` change in a PatchOp. Other attributes are accepted and ignored: LaylaFlow does not store them here. */
export function parsePatchActive(body: unknown): { ok: true; active?: boolean } | { ok: false; detail: string } {
  const b = body as { schemas?: unknown; Operations?: unknown }
  if (!b || typeof b !== 'object' || !Array.isArray(b.Operations) || b.Operations.length === 0 || b.Operations.length > 50) return { ok: false, detail: 'Operations must be a list of 1 to 50 operations' }
  let active: boolean | undefined
  for (const raw of b.Operations as Array<{ op?: unknown; path?: unknown; value?: unknown }>) {
    const op = typeof raw?.op === 'string' ? raw.op.toLowerCase() : ''
    if (!['add', 'replace', 'remove'].includes(op)) return { ok: false, detail: `Unsupported operation "${String(raw?.op).slice(0, 20)}"` }
    const path = typeof raw.path === 'string' ? raw.path.toLowerCase() : ''
    if (path === 'active') {
      if (op === 'remove') return { ok: false, detail: 'active cannot be removed' }
      const v = parseActive(raw.value)
      if (v === undefined) return { ok: false, detail: 'active must be true or false' }
      active = v
    } else if (!path && raw.value && typeof raw.value === 'object' && 'active' in (raw.value as object)) {
      const v = parseActive((raw.value as { active: unknown }).active)
      if (v === undefined) return { ok: false, detail: 'active must be true or false' }
      active = v
    }
  }
  return { ok: true, active }
}

// ---------- discovery documents ----------
const serviceProviderConfig = (baseUrl: string) => ({
  schemas: ['urn:ietf:params:scim:schemas:core:2.0:ServiceProviderConfig'],
  documentationUri: `${baseUrl}/docs/SCIM.md`,
  patch: { supported: true },
  bulk: { supported: false, maxOperations: 0, maxPayloadSize: 0 },
  filter: { supported: true, maxResults: SCIM_MAX_PAGE },
  changePassword: { supported: false },
  sort: { supported: false },
  etag: { supported: false },
  authenticationSchemes: [{ type: 'oauthbearertoken', name: 'Bearer token', description: 'A SCIM token created by an organization owner or admin', primary: true }],
  meta: { resourceType: 'ServiceProviderConfig', location: `${baseUrl}/api/scim/v2/ServiceProviderConfig` },
})
const resourceTypes = (baseUrl: string) => [{
  schemas: ['urn:ietf:params:scim:schemas:core:2.0:ResourceType'], id: 'User', name: 'User', endpoint: '/Users', schema: SCIM_USER_SCHEMA,
  meta: { resourceType: 'ResourceType', location: `${baseUrl}/api/scim/v2/ResourceTypes/User` },
}]
const schemas = [{
  id: SCIM_USER_SCHEMA, name: 'User', description: 'A LaylaFlow organization member',
  attributes: [
    { name: 'userName', type: 'string', multiValued: false, required: true, mutability: 'immutable', uniqueness: 'server' },
    { name: 'displayName', type: 'string', multiValued: false, required: false, mutability: 'readOnly' },
    { name: 'emails', type: 'complex', multiValued: true, required: false, mutability: 'readOnly' },
    { name: 'active', type: 'boolean', multiValued: false, required: false, mutability: 'readWrite' },
  ],
}]

// ---------- the request handler ----------
async function readJson(req: Request): Promise<{ ok: true; body: unknown } | { ok: false; res: Response }> {
  const declared = Number(req.headers.get('content-length') || 0)
  if (declared > SCIM_MAX_BODY_BYTES) return { ok: false, res: scimError(413, 'Request body is too large') }
  const reader = req.body?.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  if (reader) {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > SCIM_MAX_BODY_BYTES) { void reader.cancel(); return { ok: false, res: scimError(413, 'Request body is too large') } }
      chunks.push(value)
    }
  }
  try { return { ok: true, body: JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null') } } catch { return { ok: false, res: scimError(400, 'Body is not valid JSON', 'invalidSyntax') } }
}

const MANAGED_ELSEWHERE = 'Owners and admins are managed in LaylaFlow, not through SCIM'

function mapInviteError(err: unknown): Response {
  const message = err instanceof Error ? err.message : ''
  if (message === 'Member limit reached') return scimError(403, 'The organization has reached its member limit')
  if (message === 'User is already an active member of this organization') return scimError(409, 'User already exists', 'uniqueness')
  // Includes "belongs to another organization": say nothing that reveals other tenants.
  if (message === 'User already belongs to another organization') return scimError(409, 'This user cannot be added to this organization', 'uniqueness')
  if (message === 'Invitation email could not be sent') return scimError(502, 'The invitation email could not be sent; try again')
  return scimError(500, 'The user could not be created')
}

export async function handleScimRequest(req: Request, segments: string[], deps: ScimDeps): Promise<Response> {
  const { store, baseUrl } = deps

  // --- authenticate ---
  const header = req.headers.get('authorization') || ''
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : ''
  const unauthorized = () => scimError(401, 'A valid SCIM token is required', undefined, { 'WWW-Authenticate': 'Bearer' })
  if (!SCIM_TOKEN_PATTERN.test(token)) return unauthorized()
  const hash = hashScimToken(token)
  let row: ScimTokenRow | null
  try { row = await store.findToken(hash) } catch { return scimError(503, 'Temporarily unavailable') }
  if (!row || row.revokedAt) return unauthorized()
  let manager: boolean
  try { manager = await store.isManager(row.orgId, row.createdBy) } catch { return scimError(503, 'Temporarily unavailable') }
  // SCIM acts as the person who issued the token. If they lost admin rights, the token stops working.
  if (!manager) return unauthorized()
  try { if (!(await store.rateLimit(`scim:${row.id}`))) return scimError(429, 'Too many requests', undefined, { 'Retry-After': '60' }) } catch { return scimError(503, 'Temporarily unavailable') }
  void store.touchToken(row.id).catch(() => undefined)

  const orgId = row.orgId
  const actor = row.createdBy
  const method = req.method.toUpperCase()
  const [resource, id, ...rest] = segments
  if (rest.length) return scimError(404, 'Not found')
  const url = new URL(req.url)

  // --- discovery ---
  if (method === 'GET' && !id) {
    if (resource === 'ServiceProviderConfig') return scimJson(serviceProviderConfig(baseUrl))
    if (resource === 'ResourceTypes') return scimJson({ schemas: [SCIM_LIST_SCHEMA], totalResults: 1, startIndex: 1, itemsPerPage: 1, Resources: resourceTypes(baseUrl) })
    if (resource === 'Schemas') return scimJson({ schemas: [SCIM_LIST_SCHEMA], totalResults: 1, startIndex: 1, itemsPerPage: 1, Resources: schemas })
  }
  if (resource !== 'Users') return scimError(404, 'Not found')

  const respondUser = (m: ScimMember, status = 200, headers: Record<string, string> = {}) => scimJson(toScimUser(m, baseUrl), status, { ...headers, Location: `${baseUrl}/api/scim/v2/Users/${encodeURIComponent(m.id)}` })

  try {
    // --- collection ---
    if (!id) {
      if (method === 'GET') {
        const filter = parseFilter(url.searchParams.get('filter'))
        if (!filter.ok) return scimError(400, 'Only the filter userName eq "value" is supported', 'invalidFilter')
        const startIndex = Math.max(1, Math.floor(Number(url.searchParams.get('startIndex'))) || 1)
        const requested = url.searchParams.get('count')
        const count = requested === null ? SCIM_MAX_PAGE : Math.min(SCIM_MAX_PAGE, Math.max(0, Math.floor(Number(requested)) || 0))
        const { members, total } = await store.list(orgId, { email: filter.email, offset: startIndex - 1, limit: count })
        return scimJson({ schemas: [SCIM_LIST_SCHEMA], totalResults: total, startIndex, itemsPerPage: members.length, Resources: members.map(m => toScimUser(m, baseUrl)) })
      }
      if (method === 'POST') {
        const parsed = await readJson(req)
        if (!parsed.ok) return parsed.res
        const body = parsed.body as { userName?: unknown; emails?: Array<{ value?: unknown; primary?: unknown }>; active?: unknown } | null
        if (!body || typeof body !== 'object') return scimError(400, 'Body must be a User object', 'invalidSyntax')
        // userName is the identifier providers look people up by, so a userName that is not an address is an error,
        // not something to quietly replace with another field. emails is used only when userName is absent.
        const email = body.userName !== undefined ? normalizeEmail(body.userName) : normalizeEmail(Array.isArray(body.emails) ? (body.emails.find(e => e?.primary) ?? body.emails[0])?.value : undefined)
        if (!email) return scimError(400, 'userName must be a valid email address', 'invalidValue')
        if (body.active !== undefined && parseActive(body.active) === false) return scimError(400, 'A user cannot be created deactivated; create it active, then deactivate', 'invalidValue')
        const existing = await store.findByEmail(orgId, email)
        if (existing) return scimError(409, 'User already exists', 'uniqueness')
        let member: ScimMember
        try { member = await store.invite(orgId, actor, email) } catch (err) { return mapInviteError(err) }
        await store.audit(orgId, actor, 'created', member)
        return respondUser(member, 201)
      }
      return scimError(405, 'Method not allowed', undefined, { Allow: 'GET, POST' })
    }

    // --- one user ---
    const member = await store.get(orgId, id)
    if (!member) return scimError(404, 'User not found')

    if (method === 'GET') return respondUser(member)

    if (method === 'DELETE') {
      if (member.role !== 'member') return scimError(403, MANAGED_ELSEWHERE, 'mutability')
      await store.remove(orgId, actor, member)
      await store.audit(orgId, actor, 'removed', member)
      return new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } })
    }

    if (method === 'PATCH' || method === 'PUT') {
      const parsed = await readJson(req)
      if (!parsed.ok) return parsed.res
      let wantActive: boolean | undefined
      if (method === 'PATCH') {
        const patch = parsePatchActive(parsed.body)
        if (!patch.ok) return scimError(400, patch.detail, 'invalidValue')
        wantActive = patch.active
      } else {
        const body = parsed.body as { userName?: unknown; active?: unknown } | null
        if (!body || typeof body !== 'object') return scimError(400, 'Body must be a User object', 'invalidSyntax')
        const name = body.userName === undefined ? member.email : normalizeEmail(body.userName)
        if (!name) return scimError(400, 'userName must be a valid email address', 'invalidValue')
        if (name !== member.email) return scimError(400, 'userName cannot be changed', 'mutability')
        // PUT replaces the resource; an omitted `active` means active.
        wantActive = body.active === undefined ? true : parseActive(body.active)
        if (wantActive === undefined) return scimError(400, 'active must be true or false', 'invalidValue')
      }
      const isActive = member.status !== 'suspended'
      if (wantActive !== undefined && wantActive !== isActive) {
        if (member.role !== 'member') return scimError(403, MANAGED_ELSEWHERE, 'mutability')
        if (wantActive === false) {
          if (member.userId) await store.setStatus(orgId, actor, member.userId, 'suspend')
          else await store.remove(orgId, actor, member) // a pending invitation has no account to suspend: withdraw it
          await store.audit(orgId, actor, 'suspended', member)
        } else {
          if (!member.userId) return scimError(404, 'User not found')
          await store.setStatus(orgId, actor, member.userId, 'reactivate')
          await store.audit(orgId, actor, 'reactivated', member)
        }
      }
      const fresh = await store.get(orgId, id)
      // A withdrawn invitation no longer exists: report it as deactivated.
      return respondUser(fresh ?? { ...member, status: 'suspended' })
    }
    return scimError(405, 'Method not allowed', undefined, { Allow: 'GET, PUT, PATCH, DELETE' })
  } catch (err) {
    const message = err instanceof Error ? err.message : ''
    if (message === 'Member not found') return scimError(404, 'User not found')
    if (message.startsWith('actor is not')) return unauthorized()
    return scimError(500, 'The request could not be completed')
  }
}
