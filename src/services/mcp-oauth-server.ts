import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { safeSingle } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { writeAuditLog } from '@/services/audit-log'

/**
 * LaylaFlow as a sign-in provider for AI assistants. The assistant registers as a public client,
 * a signed-in owner or admin approves it, and the assistant swaps a one-time code (with PKCE) for
 * a short-lived service API token and a rotating refresh token. The access token is an ordinary
 * api_tokens row, so the MCP endpoint and its scope checks do not change.
 */

export const OAUTH_ACCESS_TOKEN_SECONDS = 60 * 60
export const OAUTH_REFRESH_TOKEN_SECONDS = 30 * 24 * 60 * 60
export const OAUTH_CODE_SECONDS = 5 * 60

/** What a person may grant. Running workflows is optional and off by default. */
export const OAUTH_DEFAULT_SCOPES = ['mcp:access', 'workflows:read', 'workflows:write', 'credentials:read', 'executions:read'] as const
export const OAUTH_OPTIONAL_SCOPES = ['mcp:execute'] as const
export const OAUTH_ALLOWED_SCOPES: readonly string[] = [...OAUTH_DEFAULT_SCOPES, ...OAUTH_OPTIONAL_SCOPES]

export class OAuthError extends Error {
  constructor(public readonly code: string, message: string, public readonly status = 400) {
    super(message)
    this.name = 'OAuthError'
  }
}

export interface OAuthClient { id: string; clientName: string; redirectUris: string[] }
export interface CodeRow { clientId: string; userId: string; orgId: string; scopes: string[]; redirectUri: string; codeChallenge: string }
export interface RefreshRow { familyId: string; clientId: string; userId: string; orgId: string; scopes: string[]; apiTokenId: string | null; usedAt: string | null; revokedAt: string | null; expiresAt: string }

export interface OAuthServerStore {
  insertClient(client: OAuthClient): Promise<void>
  getClient(id: string): Promise<OAuthClient | null>
  insertCode(row: CodeRow & { codeHash: string; expiresAt: string }): Promise<void>
  /** Marks an unused, unexpired code as used and returns it. Null when it was not claimable. */
  claimCode(codeHash: string, nowIso: string): Promise<CodeRow | null>
  insertApiToken(row: { orgId: string; userId: string; name: string; tokenPrefix: string; tokenHash: string; scopes: string[]; expiresAt: string }): Promise<string | null>
  /** True when the token exists and has not been revoked (expiry is not considered). */
  apiTokenIsLive(id: string): Promise<boolean>
  revokeApiTokens(ids: string[]): Promise<void>
  insertRefresh(row: { tokenHash: string; familyId: string; clientId: string; userId: string; orgId: string; scopes: string[]; apiTokenId: string; expiresAt: string }): Promise<void>
  getRefresh(tokenHash: string): Promise<RefreshRow | null>
  /** Marks an unused, unrevoked, unexpired refresh token as used and returns it. */
  claimRefresh(tokenHash: string, nowIso: string): Promise<RefreshRow | null>
  /** Revokes every refresh token of a family and the access tokens issued with them. */
  revokeFamily(familyId: string, nowIso: string): Promise<void>
  getRole(userId: string, orgId: string): Promise<string | null>
  audit(entry: { orgId: string; userId: string; action: string; resourceId?: string; metadata?: Record<string, unknown> }): Promise<void>
}

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex')
const pkceChallenge = (verifier: string) => createHash('sha256').update(verifier).digest('base64url')

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a)
  const right = Buffer.from(b)
  return left.length === right.length && timingSafeEqual(left, right)
}

/** https everywhere. Plain http is allowed only for loopback addresses, which desktop tools use. */
export function isAcceptableRedirectUri(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 2000) return false
  let url: URL
  try { url = new URL(value) } catch { return false }
  if (url.username || url.password || url.hash) return false
  if (url.protocol === 'https:') return true
  return url.protocol === 'http:' && (url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]')
}

/** Strips control characters so a client cannot pass off odd text as its own name. */
function cleanClientName(value: unknown): string {
  const text = typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim() : ''
  return text.slice(0, 100)
}

export function parseScopes(raw: unknown): string[] {
  const requested = typeof raw === 'string' && raw.trim() ? raw.trim().split(/\s+/) : [...OAUTH_DEFAULT_SCOPES]
  const unique = [...new Set(requested)]
  const unknown = unique.filter(s => !OAUTH_ALLOWED_SCOPES.includes(s))
  if (unknown.length) throw new OAuthError('invalid_scope', `Scope not allowed: ${unknown[0]}`)
  if (!unique.includes('mcp:access')) unique.unshift('mcp:access')
  return unique
}

export function createOAuthServer(store: OAuthServerStore, now: () => number = Date.now) {
  async function registerClient(body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const uris = body.redirect_uris
    if (!Array.isArray(uris) || uris.length < 1 || uris.length > 5 || !uris.every(isAcceptableRedirectUri)) {
      throw new OAuthError('invalid_redirect_uri', 'redirect_uris must be 1 to 5 https addresses (http only for localhost)')
    }
    const method = body.token_endpoint_auth_method
    if (method !== undefined && method !== 'none') throw new OAuthError('invalid_client_metadata', 'Only public clients are supported (token_endpoint_auth_method "none")')
    const name = cleanClientName(body.client_name) || 'AI assistant'
    const client: OAuthClient = { id: `mcpc_${randomBytes(18).toString('base64url')}`, clientName: name, redirectUris: [...new Set(uris as string[])] }
    await store.insertClient(client)
    return {
      client_id: client.id,
      client_name: client.clientName,
      redirect_uris: client.redirectUris,
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      client_id_issued_at: Math.floor(now() / 1000),
    }
  }

  /** Checks an authorization request and returns what the consent page should show. */
  async function describeAuthorization(params: { clientId: string; redirectUri: string; responseType?: string; codeChallenge?: string; codeChallengeMethod?: string; scope?: string }) {
    const client = await store.getClient(params.clientId)
    if (!client) throw new OAuthError('invalid_client', 'Unknown app')
    if (!client.redirectUris.includes(params.redirectUri)) throw new OAuthError('invalid_redirect_uri', 'This return address was not registered by the app')
    if (params.responseType !== 'code') throw new OAuthError('unsupported_response_type', 'response_type must be code')
    if (params.codeChallengeMethod !== 'S256' || !/^[A-Za-z0-9_-]{43,128}$/.test(params.codeChallenge || '')) {
      throw new OAuthError('invalid_request', 'PKCE with the S256 method is required')
    }
    return { client, requestedScopes: parseScopes(params.scope) }
  }

  /** Called after a signed-in person approved. Returns the one-time code. */
  async function issueCode(input: { userId: string; orgId: string; clientId: string; redirectUri: string; codeChallenge: string; grantedScopes: string[] }): Promise<string> {
    const role = await store.getRole(input.userId, input.orgId)
    if (role !== 'owner' && role !== 'admin') throw new OAuthError('access_denied', 'Only an organization owner or admin can connect an assistant', 403)
    const granted = parseScopes(input.grantedScopes.join(' '))
    const code = randomBytes(32).toString('base64url')
    await store.insertCode({
      codeHash: sha256(code), clientId: input.clientId, userId: input.userId, orgId: input.orgId, scopes: granted,
      redirectUri: input.redirectUri, codeChallenge: input.codeChallenge, expiresAt: new Date(now() + OAUTH_CODE_SECONDS * 1000).toISOString(),
    })
    await store.audit({ orgId: input.orgId, userId: input.userId, action: 'mcp.oauth_authorize', resourceId: input.clientId, metadata: { scopes: granted } })
    return code
  }

  async function mintTokens(row: { userId: string; orgId: string; clientId: string; scopes: string[]; familyId: string }, clientName: string) {
    const accessToken = `lf_live_${randomBytes(32).toString('base64url')}`
    const refreshToken = `lf_rt_${randomBytes(32).toString('base64url')}`
    const apiTokenId = await store.insertApiToken({
      orgId: row.orgId, userId: row.userId, name: `${clientName} (sign-in)`.slice(0, 80).padEnd(2, ' '),
      tokenPrefix: accessToken.slice(0, 16), tokenHash: sha256(accessToken), scopes: row.scopes,
      expiresAt: new Date(now() + OAUTH_ACCESS_TOKEN_SECONDS * 1000).toISOString(),
    })
    if (!apiTokenId) throw new OAuthError('server_error', 'Could not issue the access token', 500)
    await store.insertRefresh({
      tokenHash: sha256(refreshToken), familyId: row.familyId, clientId: row.clientId, userId: row.userId, orgId: row.orgId,
      scopes: row.scopes, apiTokenId, expiresAt: new Date(now() + OAUTH_REFRESH_TOKEN_SECONDS * 1000).toISOString(),
    })
    return {
      access_token: accessToken, token_type: 'Bearer', expires_in: OAUTH_ACCESS_TOKEN_SECONDS,
      refresh_token: refreshToken, scope: row.scopes.join(' '),
    }
  }

  async function exchangeCode(input: { code: string; clientId: string; redirectUri: string; codeVerifier: string }) {
    if (!input.code || !input.clientId || !input.redirectUri || !input.codeVerifier) throw new OAuthError('invalid_request', 'code, client_id, redirect_uri and code_verifier are required')
    if (!/^[A-Za-z0-9._~-]{43,128}$/.test(input.codeVerifier)) throw new OAuthError('invalid_grant', 'Invalid code_verifier')
    const claimed = await store.claimCode(sha256(input.code), new Date(now()).toISOString())
    if (!claimed) throw new OAuthError('invalid_grant', 'The code is invalid, expired or already used')
    // The code is spent from here on, whatever else fails.
    if (claimed.clientId !== input.clientId || claimed.redirectUri !== input.redirectUri) throw new OAuthError('invalid_grant', 'The code was issued to a different app or return address')
    if (!safeEqual(pkceChallenge(input.codeVerifier), claimed.codeChallenge)) throw new OAuthError('invalid_grant', 'The code verifier does not match')
    const client = await store.getClient(claimed.clientId)
    if (!client) throw new OAuthError('invalid_client', 'Unknown app')
    const role = await store.getRole(claimed.userId, claimed.orgId)
    if (role !== 'owner' && role !== 'admin') throw new OAuthError('access_denied', 'The person who approved is no longer an owner or admin', 403)
    const tokens = await mintTokens({ ...claimed, familyId: crypto.randomUUID() }, client.clientName)
    await store.audit({ orgId: claimed.orgId, userId: claimed.userId, action: 'mcp.oauth_token', resourceId: claimed.clientId, metadata: { grant: 'authorization_code' } })
    return tokens
  }

  async function refresh(input: { refreshToken: string; clientId: string }) {
    if (!input.refreshToken || !input.clientId) throw new OAuthError('invalid_request', 'refresh_token and client_id are required')
    const hash = sha256(input.refreshToken)
    const nowIso = new Date(now()).toISOString()
    const claimed = await store.claimRefresh(hash, nowIso)
    if (!claimed) {
      // A used token coming back means two parties hold it. End the whole family.
      const existing = await store.getRefresh(hash)
      if (existing && existing.usedAt) {
        await store.revokeFamily(existing.familyId, nowIso)
        await store.audit({ orgId: existing.orgId, userId: existing.userId, action: 'mcp.oauth_refresh_reuse', resourceId: existing.clientId })
      }
      throw new OAuthError('invalid_grant', 'The refresh token is invalid, expired or already used')
    }
    if (claimed.clientId !== input.clientId) {
      await store.revokeFamily(claimed.familyId, nowIso)
      throw new OAuthError('invalid_grant', 'The refresh token belongs to a different app')
    }
    // A person who disconnected the assistant revoked its current access token.
    if (!claimed.apiTokenId || !(await store.apiTokenIsLive(claimed.apiTokenId))) {
      await store.revokeFamily(claimed.familyId, nowIso)
      throw new OAuthError('invalid_grant', 'This assistant was disconnected')
    }
    const role = await store.getRole(claimed.userId, claimed.orgId)
    if (role !== 'owner' && role !== 'admin') {
      await store.revokeFamily(claimed.familyId, nowIso)
      throw new OAuthError('invalid_grant', 'The person who connected this assistant is no longer an owner or admin')
    }
    const client = await store.getClient(claimed.clientId)
    if (!client) throw new OAuthError('invalid_client', 'Unknown app')
    const tokens = await mintTokens(claimed, client.clientName)
    await store.revokeApiTokens([claimed.apiTokenId])
    await store.audit({ orgId: claimed.orgId, userId: claimed.userId, action: 'mcp.oauth_token', resourceId: claimed.clientId, metadata: { grant: 'refresh_token' } })
    return tokens
  }

  return { registerClient, describeAuthorization, issueCode, exchangeCode, refresh }
}

// ─── Database store ──────────────────────────────────────

const REFRESH_COLUMNS = 'family_id,client_id,user_id,org_id,scopes,api_token_id,used_at,revoked_at,expires_at'
const toRefresh = (r: Record<string, unknown>): RefreshRow => ({
  familyId: String(r.family_id), clientId: String(r.client_id), userId: String(r.user_id), orgId: String(r.org_id),
  scopes: Array.isArray(r.scopes) ? r.scopes.map(String) : [], apiTokenId: r.api_token_id ? String(r.api_token_id) : null,
  usedAt: r.used_at ? String(r.used_at) : null, revokedAt: r.revoked_at ? String(r.revoked_at) : null, expiresAt: String(r.expires_at),
})

export const defaultOAuthStore: OAuthServerStore = {
  async insertClient(c) {
    const { error } = await supabaseAdmin.from('mcp_oauth_clients').insert({ id: c.id, client_name: c.clientName, redirect_uris: c.redirectUris })
    if (error) throw new OAuthError('server_error', 'Could not register the app', 500)
  },
  async getClient(id) {
    const { data, error } = await safeSingle<Record<string, unknown>>(supabaseAdmin.from('mcp_oauth_clients').select('id,client_name,redirect_uris').eq('id', id))
    if (error || !data) return null
    return { id: String(data.id), clientName: String(data.client_name), redirectUris: Array.isArray(data.redirect_uris) ? data.redirect_uris.map(String) : [] }
  },
  async insertCode(r) {
    const { error } = await supabaseAdmin.from('mcp_oauth_codes').insert({
      code_hash: r.codeHash, client_id: r.clientId, user_id: r.userId, org_id: r.orgId, scopes: r.scopes,
      redirect_uri: r.redirectUri, code_challenge: r.codeChallenge, expires_at: r.expiresAt,
    })
    if (error) throw new OAuthError('server_error', 'Could not create the code', 500)
  },
  async claimCode(codeHash, nowIso) {
    const { data, error } = await supabaseAdmin.from('mcp_oauth_codes')
      .update({ used_at: nowIso }).eq('code_hash', codeHash).is('used_at', null).gt('expires_at', nowIso)
      .select('client_id,user_id,org_id,scopes,redirect_uri,code_challenge')
    const row = !error && Array.isArray(data) ? data[0] as Record<string, unknown> | undefined : undefined
    if (!row) return null
    return {
      clientId: String(row.client_id), userId: String(row.user_id), orgId: String(row.org_id),
      scopes: Array.isArray(row.scopes) ? row.scopes.map(String) : [], redirectUri: String(row.redirect_uri), codeChallenge: String(row.code_challenge),
    }
  },
  async insertApiToken(r) {
    const { data, error } = await supabaseAdmin.from(TABLES.api_tokens).insert({
      org_id: r.orgId, user_id: r.userId, name: r.name, token_prefix: r.tokenPrefix, token_hash: r.tokenHash,
      scopes: r.scopes, expires_at: r.expiresAt, mcp_runs_need_approval: true,
    }).select('id').single()
    return error || !data ? null : String((data as Record<string, unknown>).id)
  },
  async apiTokenIsLive(id) {
    const { data, error } = await safeSingle<Record<string, unknown>>(supabaseAdmin.from(TABLES.api_tokens).select('id,revoked_at').eq('id', id))
    return !error && !!data && !data.revoked_at
  },
  async revokeApiTokens(ids) {
    if (!ids.length) return
    await supabaseAdmin.from(TABLES.api_tokens).update({ revoked_at: new Date().toISOString() }).in('id', ids).is('revoked_at', null)
  },
  async insertRefresh(r) {
    const { error } = await supabaseAdmin.from('mcp_oauth_refresh_tokens').insert({
      token_hash: r.tokenHash, family_id: r.familyId, client_id: r.clientId, user_id: r.userId, org_id: r.orgId,
      scopes: r.scopes, api_token_id: r.apiTokenId, expires_at: r.expiresAt,
    })
    if (error) throw new OAuthError('server_error', 'Could not issue the refresh token', 500)
  },
  async getRefresh(tokenHash) {
    const { data, error } = await safeSingle<Record<string, unknown>>(supabaseAdmin.from('mcp_oauth_refresh_tokens').select(REFRESH_COLUMNS).eq('token_hash', tokenHash))
    return error || !data ? null : toRefresh(data)
  },
  async claimRefresh(tokenHash, nowIso) {
    const { data, error } = await supabaseAdmin.from('mcp_oauth_refresh_tokens')
      .update({ used_at: nowIso }).eq('token_hash', tokenHash).is('used_at', null).is('revoked_at', null).gt('expires_at', nowIso)
      .select(REFRESH_COLUMNS)
    const row = !error && Array.isArray(data) ? data[0] as Record<string, unknown> | undefined : undefined
    return row ? toRefresh(row) : null
  },
  async revokeFamily(familyId, nowIso) {
    const { data } = await supabaseAdmin.from('mcp_oauth_refresh_tokens').update({ revoked_at: nowIso }).eq('family_id', familyId).select('api_token_id')
    const ids = (Array.isArray(data) ? data : []).map((r: Record<string, unknown>) => r.api_token_id).filter(Boolean).map(String)
    if (ids.length) await supabaseAdmin.from(TABLES.api_tokens).update({ revoked_at: nowIso }).in('id', ids).is('revoked_at', null)
  },
  async getRole(userId, orgId) {
    const { data, error } = await safeSingle<Record<string, unknown>>(
      supabaseAdmin.from(TABLES.organization_members).select('role,status').eq('user_id', userId).eq('org_id', orgId).eq('status', 'active'),
    )
    return error || !data ? null : String(data.role || 'member')
  },
  async audit(e) {
    try {
      await writeAuditLog({ orgId: e.orgId, userId: e.userId, action: e.action, resourceType: 'mcp_oauth', resourceId: e.resourceId, metadata: e.metadata })
    } catch { /* an audit failure must not break sign-in */ }
  },
}

export const mcpOAuthServer = createOAuthServer(defaultOAuthStore)
