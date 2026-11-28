import crypto from 'node:crypto'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { decryptCredentialAsync, encryptCredential } from './credential-vault'
import {
  buildOAuthAuthorizationUrl, checkAuthorizationResponse, createOAuthState, createPkce, discoverOAuthMetadata, exchangeAuthorizationCode,
  McpOAuthError, registerOAuthClient, type OAuthClient, type OAuthDeps, type OAuthMetadata, type OAuthTokens,
} from './mcp-oauth'

/**
 * Starting and finishing the one organization-level OAuth sign-in of an MCP server. Only an owner
 * or admin can do either. The state is single use, expires in 10 minutes, and is stored hashed;
 * the code verifier and any client secret are encrypted. Everything is re-checked when the browser
 * comes back, because things can change while the person is on the provider's screen.
 */

export const OAUTH_SESSION_TTL_MS = 10 * 60 * 1000
export const hashState = (state: string) => crypto.createHash('sha256').update(state).digest('hex')

export interface FlowServer { id: string; org_id: string; server_url: string; auth_type: string; status: string }
export interface SessionRow {
  state_hash: string; org_id: string; server_id: string; user_id: string; server_url: string; issuer: string
  authorization_endpoint: string; token_endpoint: string; resource: string; token_auth_methods: string[]; iss_parameter_supported: boolean
  redirect_uri: string; client_id: string; encrypted_client_secret: string | null; encrypted_verifier: string; expires_at: string
}
export interface ConnectionWrite {
  server_id: string; org_id: string; server_url: string; issuer: string; authorization_endpoint: string; token_endpoint: string; resource: string
  token_auth_methods: string[]; client_id: string; encrypted_client_secret: string | null; encrypted_tokens: string; access_token_expires_at: string; connected_by: string
}

export interface FlowStore {
  loadServer(orgId: string, serverId: string): Promise<FlowServer | null>
  loadServerById(serverId: string): Promise<FlowServer | null>
  isActiveAdmin(orgId: string, userId: string): Promise<boolean>
  insertSession(row: SessionRow): Promise<boolean>
  /** Atomically remove and return the session if it exists and has not expired. */
  consumeSession(stateHash: string, now: Date): Promise<SessionRow | null>
  saveConnection(row: ConnectionWrite): Promise<boolean>
}
export interface FlowDeps {
  store: FlowStore
  oauth: OAuthDeps
  discover: typeof discoverOAuthMetadata
  register: typeof registerOAuthClient
  exchange: typeof exchangeAuthorizationCode
  encrypt(data: Record<string, unknown>): string
  decrypt(encrypted: string): Promise<Record<string, unknown>>
  now(): number
}

export class McpOAuthFlowError extends Error {
  constructor(message: string, readonly status: 400 | 403 | 404 | 409 | 502 = 400) { super(message); this.name = 'McpOAuthFlowError' }
}

const asFlowError = (error: unknown, fallback: string): McpOAuthFlowError =>
  error instanceof McpOAuthFlowError ? error
    : error instanceof McpOAuthError ? new McpOAuthFlowError(error.message, error.kind === 'discovery' || error.kind === 'exchange' || error.kind === 'registration' ? 502 : 400)
      : new McpOAuthFlowError(fallback, 502)

export interface ManualClient { clientId: string; clientSecret?: string | null }

export async function startMcpOAuth(input: { orgId: string; userId: string; serverId: string; redirectUri: string; manualClient?: ManualClient | null }, deps: FlowDeps): Promise<{ authorizationUrl: string; state: string; issuerHost: string }> {
  if (!(await deps.store.isActiveAdmin(input.orgId, input.userId))) throw new McpOAuthFlowError('Only an owner or admin can connect a server', 403)
  const server = await deps.store.loadServer(input.orgId, input.serverId)
  if (!server) throw new McpOAuthFlowError('MCP server not found', 404)
  if (server.auth_type !== 'oauth') throw new McpOAuthFlowError('This server is not set to use OAuth', 409)
  if (server.status !== 'active') throw new McpOAuthFlowError('This MCP server is disabled', 409)

  let meta: OAuthMetadata
  let client: OAuthClient
  try {
    meta = await deps.discover(server.server_url, deps.oauth)
    client = input.manualClient?.clientId
      ? { clientId: input.manualClient.clientId, clientSecret: input.manualClient.clientSecret || null }
      : await deps.register(meta, input.redirectUri, deps.oauth)
  } catch (error) { throw asFlowError(error, 'Could not start the sign-in') }

  const pkce = createPkce()
  const state = createOAuthState()
  const inserted = await deps.store.insertSession({
    state_hash: hashState(state), org_id: input.orgId, server_id: server.id, user_id: input.userId, server_url: server.server_url,
    issuer: meta.issuer, authorization_endpoint: meta.authorizationEndpoint, token_endpoint: meta.tokenEndpoint, resource: meta.resource,
    token_auth_methods: meta.tokenAuthMethods, iss_parameter_supported: meta.issParameterSupported, redirect_uri: input.redirectUri, client_id: client.clientId,
    encrypted_client_secret: client.clientSecret ? deps.encrypt({ secret: client.clientSecret }) : null,
    encrypted_verifier: deps.encrypt({ verifier: pkce.verifier }), expires_at: new Date(deps.now() + OAUTH_SESSION_TTL_MS).toISOString(),
  })
  if (!inserted) throw new McpOAuthFlowError('Could not start the sign-in', 502)
  return { authorizationUrl: buildOAuthAuthorizationUrl({ meta, clientId: client.clientId, redirectUri: input.redirectUri, state, challenge: pkce.challenge }), state, issuerHost: new URL(meta.issuer).host }
}

export async function completeMcpOAuth(input: { state: string; code?: string | null; error?: string | null; iss?: string | null }, deps: FlowDeps): Promise<{ serverId: string }> {
  // Single use: a replayed callback finds nothing.
  const session = await deps.store.consumeSession(hashState(input.state), new Date(deps.now()))
  if (!session) throw new McpOAuthFlowError('This sign-in link is invalid or has expired. Start the connection again.')

  // Re-check at the point where tokens would be stored.
  if (!(await deps.store.isActiveAdmin(session.org_id, session.user_id))) throw new McpOAuthFlowError('Your organization access is no longer active.', 403)
  const server = await deps.store.loadServer(session.org_id, session.server_id)
  if (!server || server.auth_type !== 'oauth') throw new McpOAuthFlowError('This MCP server no longer uses OAuth.', 409)
  if (server.server_url !== session.server_url) throw new McpOAuthFlowError('The server address changed during sign-in. Start the connection again.', 409)

  const meta: OAuthMetadata = {
    resource: session.resource, issuer: session.issuer, authorizationEndpoint: session.authorization_endpoint, tokenEndpoint: session.token_endpoint,
    registrationEndpoint: null, scopesSupported: [], tokenAuthMethods: session.token_auth_methods, issParameterSupported: session.iss_parameter_supported,
  }
  let tokens: OAuthTokens
  let clientSecret: string | null = null
  try {
    const { code } = checkAuthorizationResponse(meta, { code: input.code, error: input.error, iss: input.iss })
    const verifier = String((await deps.decrypt(session.encrypted_verifier)).verifier ?? '')
    if (session.encrypted_client_secret) clientSecret = String((await deps.decrypt(session.encrypted_client_secret)).secret ?? '') || null
    tokens = await deps.exchange({ meta, client: { clientId: session.client_id, clientSecret }, code, verifier, redirectUri: session.redirect_uri }, deps.oauth)
  } catch (error) { throw asFlowError(error, 'Sign-in could not be completed') }

  const saved = await deps.store.saveConnection({
    server_id: session.server_id, org_id: session.org_id, server_url: session.server_url, issuer: session.issuer, authorization_endpoint: session.authorization_endpoint,
    token_endpoint: session.token_endpoint, resource: session.resource, token_auth_methods: session.token_auth_methods, client_id: session.client_id,
    encrypted_client_secret: session.encrypted_client_secret,
    encrypted_tokens: deps.encrypt({ accessToken: tokens.accessToken, refreshToken: tokens.refreshToken, scope: tokens.scope }),
    access_token_expires_at: new Date(tokens.expiresAt).toISOString(), connected_by: session.user_id,
  })
  if (!saved) throw new McpOAuthFlowError('Could not save the connection', 502)
  return { serverId: session.server_id }
}

export const supabaseFlowStore: FlowStore = {
  async loadServer(orgId, serverId) {
    const { data } = await supabaseAdmin.from(TABLES.mcp_servers).select('id,org_id,server_url,auth_type,status').eq('id', serverId).eq('org_id', orgId).maybeSingle()
    return (data as FlowServer | null) ?? null
  },
  async loadServerById(serverId) {
    const { data } = await supabaseAdmin.from(TABLES.mcp_servers).select('id,org_id,server_url,auth_type,status').eq('id', serverId).maybeSingle()
    return (data as FlowServer | null) ?? null
  },
  async isActiveAdmin(orgId, userId) {
    const { data } = await supabaseAdmin.from(TABLES.organization_members).select('user_id').eq('org_id', orgId).eq('user_id', userId).eq('status', 'active').in('role', ['owner', 'admin']).maybeSingle()
    return !!data
  },
  async insertSession(row) {
    // Expired leftovers for this server are removed so the table cannot grow.
    await supabaseAdmin.from(TABLES.mcp_oauth_sessions).delete().eq('server_id', row.server_id).lt('expires_at', new Date().toISOString())
    const { error } = await supabaseAdmin.from(TABLES.mcp_oauth_sessions).insert(row)
    return !error
  },
  async consumeSession(stateHash, now) {
    const { data } = await supabaseAdmin.from(TABLES.mcp_oauth_sessions).delete().eq('state_hash', stateHash).gt('expires_at', now.toISOString()).select('*').maybeSingle()
    return (data as SessionRow | null) ?? null
  },
  async saveConnection(row) {
    const { data: existing } = await supabaseAdmin.from(TABLES.mcp_oauth_connections).select('token_version').eq('server_id', row.server_id).maybeSingle()
    // A new version makes any refresh that was in flight for the old tokens fail its save.
    const version = typeof existing?.token_version === 'number' ? existing.token_version + 1 : 0
    const { error } = await supabaseAdmin.from(TABLES.mcp_oauth_connections).upsert(
      { ...row, token_version: version, refresh_lock_until: null, status: 'connected', connected_at: new Date().toISOString() }, { onConflict: 'server_id' })
    return !error
  },
}

export const defaultFlowDeps = (): FlowDeps => ({
  store: supabaseFlowStore, oauth: {}, discover: discoverOAuthMetadata, register: registerOAuthClient, exchange: exchangeAuthorizationCode,
  encrypt: encryptCredential, decrypt: decryptCredentialAsync, now: () => Date.now(),
})
