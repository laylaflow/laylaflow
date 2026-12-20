/**
 * Enterprise SAML single sign-on.
 *
 * Supabase Auth owns the SAML protocol itself (GoTrue speaks SAML 2.0 with the
 * identity provider). LaylaFlow does three things around it:
 *
 *  1. Admin: owners register or remove their organization's identity provider
 *     through GoTrue's `/admin/sso/providers` API with the service key, and the
 *     connection is recorded in `org_saml_connections` so the organization can
 *     see and manage what was registered.
 *  2. Sign-in: the sign-in screen can start a single-sign-on session from an
 *     email address — GoTrue's `/sso` endpoint looks up which provider owns the
 *     email's domain and redirects to the identity provider.
 *  3. Enforcement: when the organization requires single sign-on
 *     (`organizations.require_sso`), an API token whose `amr` claim does not
 *     prove a single-sign-on session is refused for the organization's routes.
 *
 * Like two-factor (mfa.ts), everything here is server-side and fails closed.
 */
import { supabaseAdmin } from '@/lib/db'

export class SsoRequiredError extends Error {
  code = 'SSO_REQUIRED'
  constructor() {
    super('Sign in with your organization single sign-on')
  }
}

// ─── What the access token proves ─────────────────────────

/**
 * The authentication methods in a token's `amr` claim, e.g. ["password"],
 * ["magiclink"], ["totp"], ["sso/saml"], ["sso:saml"]. Entries are objects
 * `{ method, timestamp }`; plain strings are tolerated too. An unreadable or
 * missing claim returns an empty array, which every enforcement rule treats
 * as the unsafe direction.
 */
export function tokenAmrMethods(token: string): string[] {
  try {
    const part = token.split('.')[1]
    if (!part) return []
    const amr = (JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as { amr?: unknown }).amr
    if (!Array.isArray(amr)) return []
    return amr
      .map((entry) => {
        if (typeof entry === 'string') return entry
        if (entry && typeof entry === 'object' && typeof (entry as { method?: unknown }).method === 'string') {
          return (entry as { method: string }).method
        }
        return ''
      })
      .filter((method) => method.length > 0)
  } catch {
    return []
  }
}

/** True when the token's session came through single sign-on (`sso/saml`, `sso:saml`, `sso:oauth`, ...). */
export function tokenProvesSso(token: string): boolean {
  return tokenAmrMethods(token).some((method) => method.toLowerCase().startsWith('sso'))
}

/**
 * The organization-level rule, the counterpart of mustEnrollForOrg: when the
 * organization requires single sign-on, only tokens that prove a
 * single-sign-on session act for it. A password, magic-link, social or
 * two-factor token is refused, and a token whose methods cannot be read is
 * refused too (fail closed). Pure and synchronous — the token has already
 * been verified upstream; this only reads its claims.
 */
export function mustUseSso(requireSso: boolean, token: string): boolean {
  if (!requireSso) return false
  return !tokenProvesSso(token)
}

// ─── Email domains ────────────────────────────────────────

const DOMAIN_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/

/**
 * The lowercase domain of an email address, or null for anything that cannot
 * be one: whitespace, control characters, more than one @, a missing dot,
 * labels that are too long, non-ASCII. The domain decides which identity
 * provider owns the address, so a look-alike or half-parsed value must never
 * be trusted.
 */
export function ssoDomainFromEmail(email: unknown): string | null {
  if (typeof email !== 'string') return null
  const value = email.trim().toLowerCase()
  if (!value || value.length > 254 || /\s/.test(value)) return null
  const at = value.lastIndexOf('@')
  if (at <= 0 || at === value.length - 1) return null
  if (value.slice(0, at).includes('@')) return null
  const domain = value.slice(at + 1)
  if (domain.length < 3 || domain.length > 253 || !domain.includes('.')) return null
  if (!/^[\x21-\x7e]+$/.test(domain)) return null // printable ASCII only — no look-alike Unicode
  const labels = domain.split('.')
  return labels.every((label) => DOMAIN_LABEL.test(label)) ? domain : null
}

/** The same rules for a domain that arrives without an email around it. */
export function normalizeSsoDomain(domain: unknown): string | null {
  if (typeof domain !== 'string') return null
  const value = domain.trim()
  if (value.includes('@')) return null
  return ssoDomainFromEmail(`u@${value}`)
}

export function dedupeDomains(domains: unknown): string[] {
  if (!Array.isArray(domains)) return []
  const seen = new Set<string>()
  for (const domain of domains) {
    const normalized = normalizeSsoDomain(domain)
    if (normalized) seen.add(normalized)
  }
  return [...seen]
}

// ─── GoTrue HTTP calls ────────────────────────────────────

function goTrue(path: string): string {
  return `${String(process.env.NEXT_PUBLIC_SUPABASE_URL).replace(/\/$/, '')}/auth/v1${path}`
}

/** Everything the HTTP layer does, listed out so tests can drive it without a network. */
export interface SsoDeps {
  fetchImpl: typeof fetch
  baseUrl?: string
  adminKey?: string
  anonKey?: string
}

const defaultDeps = (): SsoDeps => ({
  fetchImpl: fetch,
  adminKey: process.env.SUPABASE_SERVICE_ROLE_KEY,
  anonKey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
})

async function request<T>(
  method: string,
  path: string,
  key: string,
  body?: unknown,
  deps: SsoDeps = defaultDeps(),
): Promise<{ ok: true; data: T } | { ok: false; status: number; message: string }> {
  const base = (deps.baseUrl ?? goTrue('')).replace(/\/$/, '')
  let res: Response
  try {
    res = await deps.fetchImpl(`${base}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', apikey: key, Authorization: `Bearer ${key}` },
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: 'no-store',
      signal: AbortSignal.timeout(5_000),
    })
  } catch {
    return { ok: false, status: 0, message: 'Could not reach the authentication service' }
  }
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>
  if (!res.ok) {
    return { ok: false, status: res.status, message: String(json.msg || json.message || json.error_description || 'Request failed') }
  }
  return { ok: true, data: json as T }
}

export interface RegisterSamlInput {
  /** The identity provider's metadata URL — one of the two is required. */
  metadataUrl?: string
  /** The identity provider's metadata XML, when it cannot be fetched from a URL. */
  metadataXml?: string
  /** Email domains that sign in through this provider. */
  domains: string[]
}

interface AdminSsoProviderShape {
  id?: string
  idp_entity_id?: string
  saml?: { idp_entity_id?: string }
}

/**
 * Register a SAML identity provider with Supabase Auth. Answers with the
 * provider id GoTrue assigned and the identity provider's entity id, or a
 * message when GoTrue refused (bad metadata, a domain already owned by
 * another provider, a plan without SAML). The caller only records the
 * connection when this succeeds.
 */
export async function registerSamlProvider(
  input: RegisterSamlInput,
  deps?: SsoDeps,
): Promise<{ ok: true; providerId: string; entityId: string; domains: string[] } | { ok: false; message: string }> {
  const key = deps?.adminKey ?? process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!key) return { ok: false, message: 'Single sign-on is not configured' }
  const metadataUrl = typeof input.metadataUrl === 'string' ? input.metadataUrl.trim() : ''
  const metadataXml = typeof input.metadataXml === 'string' ? input.metadataXml.trim() : ''
  const domains = dedupeDomains(input.domains)
  if (!metadataUrl === !metadataXml) return { ok: false, message: 'Send either a metadata URL or the metadata XML, not both' }
  if (metadataUrl && !/^https:\/\/[^\s]+$/.test(metadataUrl)) return { ok: false, message: 'The metadata URL must be an https URL' }
  if (metadataXml.length > 1_000_000) return { ok: false, message: 'The metadata XML is too large' }
  if (domains.length === 0) return { ok: false, message: 'At least one valid email domain is required' }
  if (domains.length > 10) return { ok: false, message: 'At most ten domains per provider' }
  const body = {
    type: 'saml',
    ...(metadataUrl ? { metadata_url: metadataUrl } : { metadata_xml: metadataXml }),
    domains,
  }
  const r = await request<Record<string, unknown>>('POST', '/admin/sso/providers', key, body, deps)
  if (!r.ok) return { ok: false, message: r.message }
  // GoTrue wraps the provider in `sso_provider`; tolerate a bare shape too.
  const raw = (r.data.sso_provider ?? r.data) as AdminSsoProviderShape
  const providerId = typeof raw.id === 'string' ? raw.id : ''
  if (!providerId) return { ok: false, message: 'The registration answer could not be read' }
  const entityId = raw.saml?.idp_entity_id ?? raw.idp_entity_id ?? ''
  return { ok: true, providerId, entityId: typeof entityId === 'string' ? entityId : '', domains }
}

/** Remove the provider from Supabase Auth. Ok when GoTrue says yes or says it is already gone. */
export async function deleteSamlProvider(providerId: string, deps?: SsoDeps): Promise<{ ok: boolean; message?: string }> {
  const key = deps?.adminKey ?? process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!key) return { ok: false, message: 'Single sign-on is not configured' }
  if (!providerId || !/^[0-9a-f-]{36}$/i.test(providerId)) return { ok: false, message: 'Invalid provider id' }
  const r = await request<unknown>('DELETE', `/admin/sso/providers/${encodeURIComponent(providerId)}`, key, undefined, deps)
  if (r.ok) return { ok: true }
  // A provider that is already gone is as good as deleted.
  if (r.status === 404) return { ok: true }
  return { ok: false, message: r.message }
}

/**
 * Start a single-sign-on session from an email address: GoTrue finds the
 * provider that owns the email's domain and answers with the identity
 * provider's sign-in URL. The redirect target must be allow-listed in the
 * Supabase project, so an unknown one is refused by GoTrue, not passed
 * through silently.
 */
export async function startSsoSignIn(
  email: string,
  redirectTo?: string,
  deps?: SsoDeps,
): Promise<{ ok: true; url: string } | { ok: false; message: string }> {
  const key = deps?.anonKey ?? process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  if (!key) return { ok: false, message: 'Single sign-on is not configured' }
  const domain = ssoDomainFromEmail(email)
  if (!domain) return { ok: false, message: 'Enter a valid work email address' }
  const body: Record<string, unknown> = { domain, skip_http_redirect: true }
  const target = typeof redirectTo === 'string' ? redirectTo.trim() : ''
  if (target) {
    // Only a path on this app or the app's own origin, never an arbitrary site.
    const appUrl = String(process.env.NEXT_PUBLIC_APP_URL || '').replace(/\/$/, '')
    const isRelativePath = /^\/(?!\/)/.test(target)
    const isAppOrigin = appUrl !== '' && target === appUrl
    const isAppUrl = appUrl !== '' && /^https?:\/\//.test(target) && target.startsWith(`${appUrl}/`)
    if (!isRelativePath && !isAppOrigin && !isAppUrl) return { ok: false, message: 'Invalid redirect target' }
    body.redirect_to = target
  }
  const r = await request<{ url?: string; redirect_url?: string }>('POST', '/sso', key, body, deps)
  if (!r.ok) return { ok: false, message: r.message }
  const url = r.data.url ?? r.data.redirect_url
  if (typeof url !== 'string' || !url) return { ok: false, message: 'The single sign-on answer could not be read' }
  return { ok: true, url }
}

// ─── The organization's own record of its connections ─────

export interface OrgSamlConnectionRow {
  id: string
  org_id: string
  provider_id: string
  idp_entity_id: string
  domains: string[]
  display_name: string | null
  status: 'active' | 'disabled'
  created_at: string
}

/** The stored connections of an organization, newest first. Throws on a database error, so callers can decide. */
export async function listOrgSamlConnections(orgId: string): Promise<OrgSamlConnectionRow[]> {
  const { data, error } = await supabaseAdmin
    .from('org_saml_connections')
    .select('id, org_id, provider_id, idp_entity_id, domains, display_name, status, created_at')
    .eq('org_id', orgId)
    .order('created_at', { ascending: false })
  if (error) throw error
  return (data ?? []) as unknown as OrgSamlConnectionRow[]
}

/** How many active connections the organization has. A database error answers 0 — the safe direction for every guard. */
export async function countActiveOrgSamlConnections(orgId: string): Promise<number> {
  try {
    const { count, error } = await supabaseAdmin
      .from('org_saml_connections')
      .select('id', { count: 'exact', head: true })
      .eq('org_id', orgId)
      .eq('status', 'active')
    if (error) return 0
    return count ?? 0
  } catch {
    return 0
  }
}
