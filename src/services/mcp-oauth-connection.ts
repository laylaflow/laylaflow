import { supabaseAdmin, TABLES } from '@/lib/db'
import { decryptCredentialAsync, encryptCredential } from './credential-vault'
import { McpClientError } from './mcp-client'
import { accessTokenNeedsRefresh, McpOAuthError, refreshAccessToken, type OAuthMetadata, type OAuthTokens } from './mcp-oauth'

/**
 * Keeps the organization-level OAuth connection of an MCP server usable: returns a valid access
 * token, refreshing it when it is about to expire.
 *
 * Refreshing is safe under concurrency. Many runs may need a token at once, and some servers
 * rotate the refresh token (the old one stops working the moment a new one is issued), so two
 * simultaneous refreshes could lose the session. A short lock allows one refresher; the others wait
 * and then use the result. Saving is compare-and-swap on `token_version`, so a stale writer can
 * never overwrite newer tokens. Tokens are decrypted only here and never put into an error.
 */

export const REFRESH_LOCK_MS = 20_000
export const REFRESH_WAIT_MS = 8_000
const POLL_MS = 250

export interface OAuthConnectionRow {
  server_id: string
  org_id: string
  server_url: string
  issuer: string
  authorization_endpoint: string
  token_endpoint: string
  resource: string
  token_auth_methods: string[]
  client_id: string
  encrypted_client_secret: string | null
  encrypted_tokens: string | null
  access_token_expires_at: string | null
  token_version: number
  status: 'connected' | 'needs_reconnect'
}

export interface OAuthConnectionStore {
  load(orgId: string, serverId: string): Promise<OAuthConnectionRow | null>
  /** Take the refresh lock for this exact token version. False when someone else holds it or the version moved on. */
  tryLock(serverId: string, version: number, until: Date, now: Date): Promise<boolean>
  /** Save new tokens only if the version is unchanged. Releases the lock. */
  saveTokens(serverId: string, version: number, encryptedTokens: string, expiresAt: Date): Promise<boolean>
  unlock(serverId: string, version: number): Promise<void>
  markNeedsReconnect(serverId: string, version: number): Promise<void>
}

export interface OAuthConnectionDeps {
  store: OAuthConnectionStore
  decrypt(encrypted: string): Promise<Record<string, unknown>>
  encrypt(data: Record<string, unknown>): string
  refresh: typeof refreshAccessToken
  now(): number
  sleep(ms: number): Promise<void>
  signal?: AbortSignal
}

export const RECONNECT_MESSAGE = 'The OAuth sign-in for this MCP server is not active. An owner or admin must reconnect it in MCP Servers.'

const authError = (message: string) => new McpClientError(message, 'auth')

export function metadataOf(row: OAuthConnectionRow): OAuthMetadata {
  return {
    resource: row.resource, issuer: row.issuer, authorizationEndpoint: row.authorization_endpoint, tokenEndpoint: row.token_endpoint,
    registrationEndpoint: null, scopesSupported: [], tokenAuthMethods: row.token_auth_methods, issParameterSupported: false,
  }
}

async function readTokens(row: OAuthConnectionRow, deps: OAuthConnectionDeps): Promise<{ accessToken: string; refreshToken: string | null; scope: string | null }> {
  if (!row.encrypted_tokens) throw authError(RECONNECT_MESSAGE)
  try {
    const data = await deps.decrypt(row.encrypted_tokens)
    if (typeof data.accessToken !== 'string' || !data.accessToken) throw new Error('bad')
    return { accessToken: data.accessToken, refreshToken: typeof data.refreshToken === 'string' ? data.refreshToken : null, scope: typeof data.scope === 'string' ? data.scope : null }
  } catch { throw authError('The stored OAuth sign-in could not be read. An owner or admin must reconnect it in MCP Servers.') }
}

export async function getMcpAccessToken(orgId: string, server: { id: string; server_url: string }, deps: OAuthConnectionDeps): Promise<string> {
  const deadline = deps.now() + REFRESH_WAIT_MS
  for (;;) {
    const row = await deps.store.load(orgId, server.id)
    if (!row || row.status !== 'connected') throw authError(RECONNECT_MESSAGE)
    // A connection made for another address is never used (the database also clears it on change).
    if (row.server_url !== server.server_url) throw authError(RECONNECT_MESSAGE)
    const expiresAt = row.access_token_expires_at ? Date.parse(row.access_token_expires_at) : NaN
    const tokens = await readTokens(row, deps)
    if (!accessTokenNeedsRefresh(expiresAt, deps.now())) return tokens.accessToken

    if (!tokens.refreshToken) {
      await deps.store.markNeedsReconnect(row.server_id, row.token_version)
      throw authError('The OAuth sign-in expired and cannot be renewed. An owner or admin must reconnect it in MCP Servers.')
    }

    const nowMs = deps.now()
    const locked = await deps.store.tryLock(row.server_id, row.token_version, new Date(nowMs + REFRESH_LOCK_MS), new Date(nowMs))
    if (!locked) {
      // Someone else is refreshing (or just finished). Wait, then look again.
      if (deps.now() >= deadline || deps.signal?.aborted) throw new McpClientError('Timed out waiting for the OAuth sign-in to be renewed', 'remote')
      await deps.sleep(POLL_MS)
      continue
    }

    let secret: string | null = null
    if (row.encrypted_client_secret) {
      try { const d = await deps.decrypt(row.encrypted_client_secret); secret = typeof d.secret === 'string' ? d.secret : null } catch { await deps.store.unlock(row.server_id, row.token_version); throw authError(RECONNECT_MESSAGE) }
    }

    let fresh: OAuthTokens
    try {
      fresh = await deps.refresh({ meta: metadataOf(row), client: { clientId: row.client_id, clientSecret: secret }, refreshToken: tokens.refreshToken }, { signal: deps.signal })
    } catch (error) {
      if (error instanceof McpOAuthError && (error.oauthError === 'invalid_grant' || error.oauthError === 'invalid_client' || error.oauthError === 'unauthorized_client')) {
        await deps.store.markNeedsReconnect(row.server_id, row.token_version)
        throw authError('The OAuth sign-in was revoked or expired. An owner or admin must reconnect it in MCP Servers.')
      }
      await deps.store.unlock(row.server_id, row.token_version)
      throw new McpClientError(error instanceof McpOAuthError ? error.message : 'Could not renew the OAuth sign-in', 'remote')
    }

    const saved = await deps.store.saveTokens(
      row.server_id, row.token_version,
      deps.encrypt({ accessToken: fresh.accessToken, refreshToken: fresh.refreshToken, scope: fresh.scope }),
      new Date(fresh.expiresAt),
    )
    if (!saved) {
      // The connection changed while we refreshed (disconnected, reconnected, or tokens replaced).
      // Our tokens are not saved, so start over from what is stored.
      await deps.store.unlock(row.server_id, row.token_version)
      continue
    }
    return fresh.accessToken
  }
}

export const supabaseOAuthStore: OAuthConnectionStore = {
  async load(orgId, serverId) {
    const { data } = await supabaseAdmin.from(TABLES.mcp_oauth_connections)
      .select('server_id,org_id,server_url,issuer,authorization_endpoint,token_endpoint,resource,token_auth_methods,client_id,encrypted_client_secret,encrypted_tokens,access_token_expires_at,token_version,status')
      .eq('server_id', serverId).eq('org_id', orgId).maybeSingle()
    return (data as OAuthConnectionRow | null) ?? null
  },
  async tryLock(serverId, version, until, now) {
    const { data } = await supabaseAdmin.from(TABLES.mcp_oauth_connections)
      .update({ refresh_lock_until: until.toISOString() })
      .eq('server_id', serverId).eq('token_version', version)
      .or(`refresh_lock_until.is.null,refresh_lock_until.lt.${now.toISOString()}`)
      .select('server_id')
    return Array.isArray(data) && data.length > 0
  },
  async saveTokens(serverId, version, encryptedTokens, expiresAt) {
    const { data } = await supabaseAdmin.from(TABLES.mcp_oauth_connections)
      .update({ encrypted_tokens: encryptedTokens, access_token_expires_at: expiresAt.toISOString(), token_version: version + 1, refresh_lock_until: null, status: 'connected' })
      .eq('server_id', serverId).eq('token_version', version).select('server_id')
    return Array.isArray(data) && data.length > 0
  },
  async unlock(serverId, version) {
    await supabaseAdmin.from(TABLES.mcp_oauth_connections).update({ refresh_lock_until: null }).eq('server_id', serverId).eq('token_version', version)
  },
  async markNeedsReconnect(serverId, version) {
    await supabaseAdmin.from(TABLES.mcp_oauth_connections)
      .update({ status: 'needs_reconnect', encrypted_tokens: null, access_token_expires_at: null, refresh_lock_until: null })
      .eq('server_id', serverId).eq('token_version', version)
  },
}

export const defaultOAuthConnectionDeps = (signal?: AbortSignal): OAuthConnectionDeps => ({
  store: supabaseOAuthStore,
  decrypt: decryptCredentialAsync,
  encrypt: encryptCredential,
  refresh: refreshAccessToken,
  now: () => Date.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  signal,
})
