import { viewerWriteBlocked } from '@/lib/viewer-role'
import { MfaRequiredError, mustEnrollForOrg, mustStepUp } from '@/lib/mfa'
import { mustUseSso, SsoRequiredError } from '@/lib/sso'
import { NextRequest, NextResponse } from 'next/server'
import { getClientIp } from '@/lib/client-ip'
import { createHash } from 'node:crypto'
import { appBaseUrl, protectedResourceMetadataUrl } from '@/lib/app-base-url'
import { MCP_ENDPOINT_PATH, requiredApiTokenScope, tokenHasScope } from '@/lib/api-token-scopes'
import { createRemoteJWKSet, decodeJwt, jwtVerify, type JWTPayload, type JWTVerifyResult } from 'jose'
import logger from '@/lib/logger'
import { reportError } from '@/lib/error-reporter'
import { incrementCounter, observeHistogram } from '@/lib/metrics'
import { formatTraceparent, runWithTrace, traceContextFromHeaders } from '@/lib/request-trace'
import { supabaseAdmin, TABLES, type TableName } from './db'
import { checkUserRateLimit, checkIpRateLimit, checkOrgRateLimit, checkRateLimit } from '@/services/rate-limiter'
import { UNRESOLVED_CLIENT_CEILING_PER_MIN } from '@/lib/rate-limit-subject'
import { writeAuditLog } from '@/services/audit-log'
import { isDomainAuditedRoute } from '@/services/audit-domain-events'
import { PaginationSchema } from '@/lib/validations'
import { readBoundedRequestBytes, RequestBodyTooLargeError, InvalidRequestBodyError } from '@/services/http-utils'
import { assertAuthSessionNotRevoked, AuthSessionRevocationUnavailableError } from '@/services/auth-session-revocations'
import { ServiceError } from '@/lib/service-errors'

// ─── Types ───────────────────────────────────────────────

export type HandlerFn = (req: NextRequest, ctx: AuthContext, params: Record<string, string>) => Promise<NextResponse>

export interface RouteConfig {
  /** Maximum request-body bytes for this route (defaults to 4 MiB). */
  maxBodyBytes?: number
  GET?: HandlerFn
  POST?: HandlerFn
  PUT?: HandlerFn
  PATCH?: HandlerFn
  DELETE?: HandlerFn
}

export interface AuthContext {
  userId: string
  orgId: string
  email: string
  role: string
  apiTokenId?: string
  apiTokenScopes?: string[]
}

// ─── Safe Single (C1 fix) ───────────────────────────────

/**
 * Wrapper around Supabase `.single()` that returns `null` instead of
 * throwing/crashing when zero rows match (Postgres error PGRST116).
 */
type SingleQuery = any

export async function safeSingle<T = Record<string, unknown>>(
  query: SingleQuery,
): Promise<{ data: T | null; error: Error | null }> {
  const result = await query.maybeSingle()
  if (result.error && (result.error as Record<string, unknown>).code === 'PGRST116') {
    return { data: null, error: null }
  }
  return result as { data: T | null; error: Error | null }
}

/**
 * Organization-scoped lookups distinguish an absent row from a failed query.
 * A database/network error must propagate to the route error handler rather
 * than being misreported as a 404 (or, in create flows, a bad project ID).
 */
async function readScopedSingle<T = Record<string, unknown>>(query: SingleQuery): Promise<T | null> {
  const { data, error } = await safeSingle<T>(query)
  if (error) throw error
  return data
}

// ─── JWKS ────────────────────────────────────────────────

const jwkCache = new Map<string, { jwks: ReturnType<typeof createRemoteJWKSet>; url: string }>()

function getJWKS(): ReturnType<typeof createRemoteJWKSet> {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!
  const jwksUrl = `${supabaseUrl}/auth/v1/.well-known/jwks.json`

  const cached = jwkCache.get(jwksUrl)
  if (cached) return cached.jwks

  const jwks = createRemoteJWKSet(new URL(jwksUrl), {
    cacheMaxAge: 300,
  })
  jwkCache.set(jwksUrl, { jwks, url: jwksUrl })
  return jwks
}

// ─── Auth ────────────────────────────────────────────────

// Last-resort verification for stacks whose tokens cannot be verified
// locally. Recent local Supabase stacks (CLI 2.x with the API-keys system)
// issue ES256 access tokens from generated signing keys but expose no JWKS
// endpoint, so neither asymmetric verification (hosted path) nor the legacy
// HS256 shared secret can validate them. Asking GoTrue itself — the exact
// authority that issued the token — whether the token is a live session is
// standard token introspection: it validates algorithm, expiry and revocation
// in one step, and the anon key it requires is already public.
async function verifyViaGoTrue(token: string, primaryError: unknown): Promise<JWTPayload> {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  if (!supabaseUrl || !anonKey) throw primaryError
  let response: Response
  try {
    response = await fetch(`${supabaseUrl.replace(/\/$/, '')}/auth/v1/user`, {
      headers: { Authorization: `Bearer ${token}`, apikey: anonKey },
      cache: 'no-store',
      signal: AbortSignal.timeout(5_000),
    })
  } catch {
    throw primaryError
  }
  if (!response.ok) throw primaryError
  const user = (await response.json()) as { id?: string }
  const sub = user.id
  if (!sub) throw primaryError
  // GoTrue has verified this token. Preserve its signed session_id/iat claims
  // so revocation checks behave identically on hosted and local Supabase stacks.
  const claims = decodeJwt(token)
  if (claims.sub !== sub) throw primaryError
  return { ...claims, iss: `${supabaseUrl.replace(/\/$/, '')}/auth/v1`, aud: 'authenticated' }
}

async function verifyToken(token: string): Promise<AuthContext> {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!
  const verifyOptions = {
    issuer: `${supabaseUrl.replace(/\/$/, '')}/auth/v1`,
    audience: 'authenticated',
  }
  let payload: JWTPayload
  try {
    payload = (await jwtVerify(token, getJWKS(), verifyOptions)).payload
  } catch (jwksError) {
    // Hosted Supabase projects publish an asymmetric JWKS, so the JWKS path
    // above is the primary and usually only verifier. Local disposable stacks
    // (`supabase start`) are the fallback case, in two generations: older
    // stacks sign HS256 with the stack's JWT secret and serve no JWKS; newer
    // stacks sign ES256 with generated keys and serve no JWKS either. Try the
    // shared secret only when one was explicitly provided to this process
    // (the secret never reaches the client), then token introspection.
    const jwtSecret = process.env.SUPABASE_JWT_SECRET
    if (!jwtSecret) {
      payload = await verifyViaGoTrue(token, jwksError)
    } else {
      try {
        payload = (
          await jwtVerify(token, new TextEncoder().encode(jwtSecret), {
            ...verifyOptions,
            algorithms: ['HS256'],
          })
        ).payload
      } catch (hs256Error) {
        payload = await verifyViaGoTrue(token, hs256Error)
      }
    }
  }

  const userId = payload.sub as string
  if (!userId) throw new Error('Invalid token: missing sub')
  await assertAuthSessionNotRevoked(token, payload, userId)

  // A person with two-factor turned on must have completed the second step. A password-only token is not enough.
  if (await mustStepUp(userId, token)) throw new MfaRequiredError()

  const { data: profile, error: profileError } = await safeSingle(
    supabaseAdmin
      .from(TABLES.profiles)
      .select('org_id, email')
      .eq('id', userId),
  )
  if (profileError) throw profileError
  const profileOrgId = (profile as Record<string, unknown> | null)?.org_id as string | undefined
  if (!profileOrgId) throw new Error('User has no organization')

  const { data: membership, error: membershipError } = await safeSingle(
    supabaseAdmin
      .from(TABLES.organization_members)
      .select('org_id, role, status, email, organizations(require_mfa, require_sso)')
      .eq('user_id', userId)
      .eq('org_id', profileOrgId)
      .eq('status', 'active'),
  )

  if (membershipError) throw membershipError
  if (!membership) throw new Error('User is not an active organization member')

  // Authorization is derived from live membership data, never JWT
  // app_metadata. JWT claims can remain stale after role changes/removal.
  const orgId = String(membership.org_id)
  const role = String(membership.role || 'member')
  const email = String((payload.email as string | undefined) || membership.email || (profile as Record<string, unknown> | null)?.email || '')

  if (!orgId || !email) throw new Error('Invalid authenticated organization membership')

  // When the organization requires two-factor, a member with no verified factor and only a
  // password-level token is blocked until they enroll. Someone who has enrolled is already
  // forced through the second step by mustStepUp above, and an aal2 token always passes.
  const orgRequireMfa = Boolean((membership as unknown as { organizations?: { require_mfa?: boolean | null } | null }).organizations?.require_mfa)
  if (await mustEnrollForOrg(orgRequireMfa, userId, token)) throw new MfaRequiredError('MFA_ENROLLMENT_REQUIRED')

  // When the organization requires single sign-on, only a token whose authentication-method
  // claim proves a single-sign-on session acts for it. Password, magic-link and social tokens
  // are refused, and a token whose methods cannot be read is refused too (fail closed).
  const orgRequireSso = Boolean((membership as unknown as { organizations?: { require_sso?: boolean | null } | null }).organizations?.require_sso)
  if (mustUseSso(orgRequireSso, token)) throw new SsoRequiredError()

  return { userId, orgId, email, role }
}

async function verifyApiToken(rawToken: string): Promise<AuthContext> {
  if (!/^lf_live_[A-Za-z0-9_-]{40,}$/.test(rawToken)) throw new Error('Invalid API token')
  const tokenHash = createHash('sha256').update(rawToken).digest('hex')
  const { data: tokenRow, error: tokenError } = await safeSingle<Record<string, unknown>>(
    supabaseAdmin.from(TABLES.api_tokens)
      .select('id,org_id,user_id,scopes,expires_at,revoked_at')
      .eq('token_hash', tokenHash),
  )
  if (tokenError || !tokenRow || tokenRow.revoked_at) throw new Error('Invalid API token')
  if (tokenRow.expires_at && Date.parse(String(tokenRow.expires_at)) <= Date.now()) throw new Error('Expired API token')
  const userId = String(tokenRow.user_id || '')
  const orgId = String(tokenRow.org_id || '')
  if (!userId || !orgId || !Array.isArray(tokenRow.scopes)) throw new Error('Invalid API token')
  const { data: membership, error: membershipError } = await safeSingle<Record<string, unknown>>(
    supabaseAdmin.from(TABLES.organization_members)
      .select('org_id,role,status,email')
      .eq('user_id', userId).eq('org_id', orgId).eq('status', 'active'),
  )
  if (membershipError || !membership) throw new Error('API token owner is not an active organization member')
  const { error: touchError } = await supabaseAdmin.from(TABLES.api_tokens)
    .update({ last_used_at: new Date().toISOString() }).eq('id', String(tokenRow.id)).is('revoked_at', null)
  if (touchError) throw touchError
  return {
    userId, orgId, role: String(membership.role || 'member'),
    email: String(membership.email || ''),
    apiTokenId: String(tokenRow.id), apiTokenScopes: tokenRow.scopes.map(String),
  }
}

async function extractAuthContext(req: NextRequest): Promise<AuthContext> {
  const authHeader = req.headers.get('authorization')
  if (!authHeader?.startsWith('Bearer ')) throw new Error('Missing or invalid authorization header')
  const token = authHeader.slice(7)
  if (token.startsWith('lf_live_')) return verifyApiToken(token)
  return verifyToken(token)
}

/**
 * The signed-in person behind a request, or null. For routes that are open to everyone but give
 * more to someone who is signed in. API tokens are not accepted here, because they are scoped to
 * specific routes by createHandlers and this helper does not check scopes.
 */
export async function tryGetSessionContext(req: NextRequest): Promise<AuthContext | null> {
  try {
    const ctx = await extractAuthContext(req)
    return ctx.apiTokenId ? null : ctx
  } catch {
    return null
  }
}

// ─── Org Access ──────────────────────────────────────────

export async function getOrgProjectIds(orgId: string): Promise<string[]> {
  const { data, error } = await supabaseAdmin
    .from(TABLES.projects)
    .select('id')
    .eq('org_id', orgId)
  if (error) throw error
  return (data || []).map((p: Record<string, unknown>) => p.id as string)
}

export async function verifyOrgAccess(
  table: TableName,
  id: string,
  orgId: string,
): Promise<Record<string, unknown> | null> {
  // Each projection is intentionally explicit. This helper is used as an
  // authorization gate by routes; it must never accidentally hydrate secrets
  // (credential ciphertext, webhook secrets, environment values, embeddings)
  // merely because a new column was added to a table.
  const scopedSelectors: Partial<Record<TableName, string>> = {
    [TABLES.organizations]: 'id, name, slug, plan, settings, require_mfa, require_sso, created_at, updated_at',
    [TABLES.projects]: 'id, name, description, org_id, settings, created_at, updated_at',
    [TABLES.workflows]: 'id, name, description, project_id, definition, version, is_active, is_valid, validation_errors, is_template, template_category, last_execution_at, created_at, updated_at',
    [TABLES.credentials]: 'id, project_id, integration_id, name, auth_type, is_valid, last_tested_at, last_error, external_store_id, external_secret_path, created_at, updated_at',
    [TABLES.knowledge_base]: 'id, document_id, project_id, source, source_path, chunk_index, chunk_count, content, metadata, status, created_at',
    [TABLES.webhooks]: 'id, project_id, workflow_id, path, integration_id, signature_type, event_types, is_active, last_triggered_at, trigger_count, stripe_endpoint_id, stripe_credential_id, shopify_subscription_ids, shopify_credential_id, github_hook_id, github_credential_id, github_owner, github_repo, telegram_credential_id, telegram_bot_id, paypal_webhook_id, paypal_credential_id, paypal_sandbox, created_at, updated_at',
    // Secrets are never part of these projections: the signing secret lives
    // only in event_subscriptions.secret_encrypted and delivery payloads stay
    // out of the authorization gate entirely.
    [TABLES.event_subscriptions]: 'id, org_id, project_id, name, endpoint_url, event_types, secret_version, status, consecutive_failures, paused_at, paused_reason, last_delivery_at, created_at, updated_at',
    [TABLES.workflow_governance_policies]: 'id, org_id, project_id, name, description, rules, enabled, created_by, created_at, updated_at',
    [TABLES.org_managed_connections]: 'id, org_id, integration_key, credential_id, created_by, created_at',
    [TABLES.external_secret_stores]: 'id, org_id, name, provider, endpoint_url, aws_region, status, last_tested_at, last_error, created_by, created_at, updated_at',
    [TABLES.event_deliveries]: 'id, subscription_id, org_id, event_type, event_id, status, attempt, max_attempts, next_attempt_at, last_response_status, last_error, delivered_at, created_at, updated_at',
    [TABLES.environments]: 'id, project_id, name, key, is_secret, created_at, updated_at',
    [TABLES.executions]: 'id, workflow_id, project_id, workflow_version, workflow_definition, timeout_ms, triggered_by, trigger_data, status, context, current_node_id, wait_kind, finished_at, started_at, duration_ms, replay_of, created_by, error, created_at',
    [TABLES.organization_members]: 'id, org_id, user_id, email, role, status, created_at, updated_at, invited_by',
    // Marketplace: listings are gated on the SELLER organization; purchases on
    // the BUYER organization (the seller-side view is checked in the studio
    // route against seller_org_id explicitly, never through this buyer gate).
    [TABLES.workflow_marketplace_listings]: 'id, seller_org_id, created_by, source_workflow_id, slug, title, tagline, description_md, category, tags, pricing_model, price_ngn_kobo, price_usd_cents, platform_fee_bps, status, published_version_id, install_count, rating_avg, created_at, updated_at',
    [TABLES.marketplace_purchases]: 'id, listing_id, version_id, seller_org_id, buyer_org_id, buyer_user_id, payment_provider, provider_reference, provider_intent, gross_amount, currency, platform_fee_amount, creator_net_amount, status, installed_workflow_id, installed_project_id, installed_at, completed_at, refunded_at, created_at',
  }

  if (table === TABLES.organizations) {
    // organizations is itself the tenant boundary; it has no org_id column.
    // The explicit equality prevents accidental cross-organization reads while
    // avoiding an invalid filter against a non-existent column.
    if (id !== orgId) return null
    return readScopedSingle(
      supabaseAdmin.from(TABLES.organizations).select(scopedSelectors[table] || 'id').eq('id', orgId),
    )
  }

  if (table === TABLES.organization_members) {
    const selector = scopedSelectors[table] || 'id'
    return readScopedSingle(
      supabaseAdmin.from(table).select(selector).eq('id', id).eq('org_id', orgId),
    )
  }

  if (table === TABLES.projects) {
    return readScopedSingle(
      supabaseAdmin.from(TABLES.projects).select(scopedSelectors[table]!).eq('id', id).eq('org_id', orgId),
    )
  }

  // Tables that carry org_id directly (event_subscriptions, event_deliveries,
  // workflow_governance_policies).
  // The equality is the whole tenant check — no join needed, and an id that
  // belongs to another org simply matches nothing.
  const orgIdScopedTables: TableName[] = [
    TABLES.event_subscriptions,
    TABLES.event_deliveries,
    TABLES.workflow_governance_policies,
    TABLES.external_secret_stores,
  ]
  if (orgIdScopedTables.includes(table)) {
    const selector = scopedSelectors[table]!
    return readScopedSingle(
      supabaseAdmin.from(table).select(selector).eq('id', id).eq('org_id', orgId),
    )
  }

  if (table === TABLES.workflow_marketplace_listings) {
    return readScopedSingle(
      supabaseAdmin.from(table).select(scopedSelectors[table]!).eq('id', id).eq('seller_org_id', orgId),
    )
  }

  if (table === TABLES.marketplace_purchases) {
    return readScopedSingle(
      supabaseAdmin.from(table).select(scopedSelectors[table]!).eq('id', id).eq('buyer_org_id', orgId),
    )
  }

  const projectScopedTables: TableName[] = [
    TABLES.credentials,
    TABLES.knowledge_base,
    TABLES.webhooks,
    TABLES.environments,
  ]
  if (projectScopedTables.includes(table)) {
    const selector = scopedSelectors[table]!
    return readScopedSingle(
      supabaseAdmin
        .from(table)
        .select(`${selector}, projects!inner(org_id)`)
        .eq('id', id)
        .eq('projects.org_id', orgId),
    )
  }

  if (table === TABLES.workflows) {
    return readScopedSingle(
      supabaseAdmin
        .from(table)
        .select(`${scopedSelectors[table]!}, projects!inner(org_id)`)
        .eq('id', id)
        .eq('projects.org_id', orgId),
    )
  }

  if (table === TABLES.executions) {
    return readScopedSingle(
      supabaseAdmin
        .from(TABLES.executions)
        .select(`${scopedSelectors[table]!}, workflows!inner(project_id, projects!inner(org_id))`)
        .eq('id', id)
        .eq('workflows.projects.org_id', orgId),
    )
  }

  if (table === TABLES.node_executions) {
    return readScopedSingle(
      supabaseAdmin
        .from(TABLES.node_executions)
        .select('id,execution_id,node_id,node_type,status,input,output,error,started_at,finished_at,duration_ms,retry_count,max_retries,created_at, executions!inner(workflow_id, workflows!inner(project_id, projects!inner(org_id)))')
        .eq('id', id)
        .eq('executions.workflows.projects.org_id', orgId),
    )
  }

  // Fail closed for every unmapped table. New tables must acquire an explicit
  // ownership projection before they can be exposed through this helper.
  return null
}

// ─── Pagination ──────────────────────────────────────────

export function parseValidatedPagination(req: NextRequest, allowedSortBy: readonly string[] = ['created_at']) {
  const url = new URL(req.url)
  const raw = Object.fromEntries(url.searchParams.entries()) as Record<string, string>
  // Preserve the established UI/API contract (pageSize) while accepting the
  // validation schema's canonical name (limit).
  if (!raw.limit && raw.pageSize) raw.limit = raw.pageSize
  const sortAllowlist = new Set(allowedSortBy)
  if (raw.sortBy && !sortAllowlist.has(raw.sortBy)) {
    return { error: 'Invalid sortBy parameter' as const }
  }
  const result = PaginationSchema.safeParse(raw)
  if (!result.success) return { error: result.error.issues[0]?.message || 'Invalid pagination parameters' as const }
  return { data: result.data }
}

export function parsePagination(req: NextRequest) {
  const url = new URL(req.url)
  const rawPage = Number.parseInt(url.searchParams.get('page') || '1', 10)
  const rawPageSize = Number.parseInt(url.searchParams.get('pageSize') || '20', 10)
  const page = Number.isFinite(rawPage) ? Math.max(1, Math.min(rawPage, 1000000)) : 1
  const pageSize = Number.isFinite(rawPageSize) ? Math.min(100, Math.max(1, rawPageSize)) : 20
  return { page, pageSize }
}

export function paginatedResponse<T>(data: T[], page: number, pageSize: number, total: number) {
  return {
    data,
    pagination: {
      page,
      pageSize,
      total,
      totalPages: Math.ceil(total / pageSize),
      hasNext: page * pageSize < total,
      hasPrev: page > 1,
    },
  }
}

// ─── Response Helpers ────────────────────────────────────

export function ok(data?: unknown, status = 200) {
  return NextResponse.json({ success: true, ...(data !== undefined ? { data } : {}) }, { status })
}

export function created(data?: unknown) {
  return NextResponse.json({ success: true, ...(data !== undefined ? { data } : {}) }, { status: 201 })
}

export function badRequest(message = 'Bad request', errors?: unknown) {
  return NextResponse.json({ success: false, error: message, ...(errors ? { errors } : {}) }, { status: 400 })
}

export function notFound(message = 'Resource not found') {
  return NextResponse.json({ success: false, error: message }, { status: 404 })
}

export function serviceUnavailable(message = 'Service temporarily unavailable') {
  return NextResponse.json({ success: false, error: message }, { status: 503 })
}

export function serverError(message = 'Internal server error') {
  return NextResponse.json({ success: false, error: message }, { status: 500 })
}

export function forbidden(message = 'Access denied') {
  return NextResponse.json({ success: false, error: message }, { status: 403 })
}

export function requireOrgRole(ctx: AuthContext, roles: Array<'owner' | 'admin' | 'member' | 'viewer'>): NextResponse | null {
  if (roles.includes(ctx.role as 'owner' | 'admin' | 'member' | 'viewer')) return null
  return forbidden('Insufficient organization permissions')
}

export function rateLimited(retryAfter?: number) {
  const headers: Record<string, string> = {}
  if (retryAfter) headers['Retry-After'] = String(retryAfter)
  headers['Cache-Control'] = 'no-store, private'
  return NextResponse.json(
    { success: false, error: 'Too many requests' },
    { status: 429, headers },
  )
}

// ─── Handler Factory ─────────────────────────────────────

export function createHandlers(config: RouteConfig) {
  type RouteContext = { params: Promise<Record<string, string>> }

  /**
   * Every request runs inside a trace (a valid incoming `traceparent` is continued), is counted and timed
   * by method and status class (route paths hold ids, so they are not a label), and hands the trace id back
   * in `traceparent` and `x-request-id` so a user report can quote it.
   */
  async function handleRequest(req: NextRequest, method: string, routeCtx?: RouteContext): Promise<NextResponse> {
    const trace = traceContextFromHeaders(req.headers)
    const startedAt = performance.now()
    let status = 500
    try {
      const response = await runWithTrace(trace, () => handleRequestInner(req, method, routeCtx))
      status = response.status
      try {
        response.headers.set('traceparent', formatTraceparent(trace))
        response.headers.set('x-request-id', trace.traceId)
      } catch {
        // A response with immutable headers (a redirect, say) is returned as it is.
      }
      return response
    } finally {
      const labels = { method, status_class: `${Math.floor(status / 100)}xx` }
      incrementCounter('laylaflow_http_requests_total', 1, labels)
      observeHistogram('laylaflow_http_request_duration_ms', performance.now() - startedAt, { method })
    }
  }

  async function handleRequestInner(req: NextRequest, method: string, routeCtx?: RouteContext): Promise<NextResponse> {
    const handler = config[method as 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE']
    if (!handler) {
      return NextResponse.json(
        { success: false, error: `Method ${method} not allowed` },
        { status: 405 },
      )
    }

    // Auth
    let authCtx: AuthContext
    try {
      authCtx = await extractAuthContext(req)
    } catch (authError) {
      // The reason (never the token) is logged so a 401 from a stale env,
      // signing-mode mismatch or missing bootstrap row is diagnosable from
      // server logs instead of surfacing as an opaque "Authentication required".
      logger.warn(
        {
          err: authError instanceof Error ? authError.message : String(authError),
          path: new URL(req.url).pathname,
          method: req.method,
        },
        'Authentication context extraction failed',
      )
      if (authError instanceof MfaRequiredError || authError instanceof SsoRequiredError) {
        return NextResponse.json(
          { success: false, error: authError.message, code: authError.code },
          { status: 401 },
        )
      }
      if (authError instanceof AuthSessionRevocationUnavailableError) {
        return serviceUnavailable('Authentication temporarily unavailable')
      }
      // MCP clients use this header to find the sign-in page (RFC 9728).
      const unauthorizedHeaders: Record<string, string> = {}
      if (new URL(req.url).pathname === MCP_ENDPOINT_PATH) {
        unauthorizedHeaders['WWW-Authenticate'] = `Bearer resource_metadata="${protectedResourceMetadataUrl(appBaseUrl(req.url))}"`
      }
      return NextResponse.json(
        { success: false, error: 'Authentication required' },
        { status: 401, headers: unauthorizedHeaders },
      )
    }

    // View-only members can read but never change anything. This is one central rule instead of a
    // role check in each of the ~300 routes, so a new write route is safe by default. The only writes
    // a viewer keeps are on their own account (password, profile, two-factor, sign-out).
    if (viewerWriteBlocked(authCtx.role, method, new URL(req.url).pathname)) {
      return forbidden('Your role is view-only. Ask an owner or admin to change your role if you need to make changes.')
    }

    // Service tokens are denied by default. Only explicitly mapped API
    // resources are reachable, and each request must carry the matching scope.
    if (authCtx.apiTokenId) {
      const requiredScope = requiredApiTokenScope(new URL(req.url).pathname, method)
      if (!tokenHasScope(authCtx.apiTokenScopes || [], requiredScope)) {
        return forbidden('API token does not grant access to this operation')
      }
    }

    // Apply independent distributed ceilings. The workspace bucket prevents a multi-user tenant
    // from multiplying its execution/LLM request rate; the IP bucket limits one source across
    // accounts; the user bucket preserves the existing individual fairness limit.
    try {
      const clientIp = getClientIp(req.headers)
      const ipLimitPromise = clientIp === 'unknown'
        ? checkRateLimit('rl:ip:unresolved-ceiling', UNRESOLVED_CLIENT_CEILING_PER_MIN, 60000)
        : checkIpRateLimit(clientIp)
      const [userLimit, ipLimit, orgLimit] = await Promise.all([
        checkUserRateLimit(authCtx.userId),
        ipLimitPromise,
        checkOrgRateLimit(authCtx.orgId),
      ])
      const blocked = [userLimit, ipLimit, orgLimit].filter(result => !result.allowed)
      if (blocked.length > 0) {
        const resetAt = Math.max(...blocked.map(result => result.resetAt))
        return rateLimited(Math.max(1, Math.ceil((resetAt - Date.now()) / 1000)))
      }
    } catch (err) {
      logger.error({ err, userId: authCtx.userId, orgId: authCtx.orgId }, 'Distributed rate limiter unavailable')
      return serviceUnavailable('Rate limiting service unavailable')
    }

    // Bound every authenticated API body before the handler can call req.json()/req.text().
    // Consume the stream once, then rebuild the NextRequest with the exact bounded bytes.
    // Large payload routes must declare an explicit higher maxBodyBytes in RouteConfig.
    if (method !== 'GET' && method !== 'HEAD') {
      try {
        const hadBody = req.body !== null
        const bytes = await readBoundedRequestBytes(req, config.maxBodyBytes ?? 4 * 1024 * 1024)
        if (hadBody) {
          const requestInit = {
            method: req.method,
            headers: req.headers,
            signal: req.signal,
          }
          req = bytes.byteLength > 0
            ? new NextRequest(req.url, {
                ...requestInit,
                body: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
              })
            : new NextRequest(req.url, requestInit)
        }
      } catch (bodyError) {
        if (bodyError instanceof RequestBodyTooLargeError) {
          return NextResponse.json({ success: false, error: 'Request body exceeds the route size limit' }, { status: 413, headers: { 'Cache-Control': 'no-store' } })
        }
        if (bodyError instanceof InvalidRequestBodyError) {
          return NextResponse.json({ success: false, error: 'Invalid request body' }, { status: 400, headers: { 'Cache-Control': 'no-store' } })
        }
        logger.warn({ error: bodyError instanceof Error ? bodyError.message : 'unknown' }, 'Request body preflight failed')
        return serviceUnavailable('Request body could not be read')
      }
    }

    // Resolve params
    const params = routeCtx?.params ? await routeCtx.params : {}

    // Execute handler
    try {
      const response = await handler(req, authCtx, params)
      // Authenticated API payloads are private by definition. Prevent browser,
      // CDN, and intermediary caches from retaining organization data, secrets,
      // execution state, or user profile information.
      response.headers.set('Cache-Control', 'no-store, private')
      if (method !== 'GET' && response.status >= 200 && response.status < 300) {
        const routePath = new URL(req.url).pathname
        // Domain-audited routes (audit-domain-events.ts) emit their own
        // structured event row; the generic coarse row is suppressed there so
        // every mutation keeps exactly one audit row.
        if (!isDomainAuditedRoute(routePath)) {
          try {
            await writeAuditLog({
              orgId: authCtx.orgId,
              userId: authCtx.userId,
              action: `${method} ${routePath}`,
              resourceType: 'api_route',
              resourceId: params.id,
              ipAddress: getClientIp(req.headers) === 'unknown' ? undefined : getClientIp(req.headers),
              userAgent: req.headers.get('user-agent') || undefined,
            })
          } catch (auditError) {
            logger.error({ auditError, userId: authCtx.userId, method, path: routePath }, 'Failed to write audit log')
          }
        }
      }
      return response
    } catch (err) {
      const routePath = new URL(req.url).pathname
      logger.error({ err, method, path: routePath }, 'API Error')
      // Vendor-neutral error report. The webhook POST is fire-and-forget;
      // reportError never throws and never blocks. Only allowlisted
      // context (route, org id) is sent — no request body, headers or
      // tokens leave the process.
      reportError(err, { service: `${method} ${routePath}`, orgId: authCtx.orgId })
      if (err instanceof ServiceError) {
        if (err.statusCode === 404) return notFound(err.message)
        if (err.statusCode === 503) return serviceUnavailable('Data Store service temporarily unavailable')
      }
      return serverError('An unexpected error occurred')
    }
  }

  return {
    GET: (req: NextRequest, routeCtx?: { params: Promise<Record<string, string>> }) => handleRequest(req, 'GET', routeCtx),
    POST: (req: NextRequest, routeCtx?: { params: Promise<Record<string, string>> }) => handleRequest(req, 'POST', routeCtx),
    PUT: (req: NextRequest, routeCtx?: { params: Promise<Record<string, string>> }) => handleRequest(req, 'PUT', routeCtx),
    PATCH: (req: NextRequest, routeCtx?: { params: Promise<Record<string, string>> }) => handleRequest(req, 'PATCH', routeCtx),
    DELETE: (req: NextRequest, routeCtx?: { params: Promise<Record<string, string>> }) => handleRequest(req, 'DELETE', routeCtx),
  }
}

export type { JWTVerifyResult }
