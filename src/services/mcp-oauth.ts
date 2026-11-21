import crypto from 'node:crypto'
import { safeFetch } from '@/lib/safe-fetch'
import { readCapped } from './mcp-client'

/**
 * OAuth 2.1 for remote MCP servers (MCP authorization spec, 2025-06-18): protected resource
 * metadata (RFC 9728), authorization server metadata (RFC 8414 / OpenID discovery), dynamic client
 * registration (RFC 7591), authorization code with PKCE (S256), resource indicators (RFC 8707),
 * and the issuer parameter (RFC 9207).
 *
 * Everything a remote party sends is untrusted. Every request goes through safeFetch (pinned DNS,
 * no private addresses, no redirects), over HTTPS only, with a size cap and a timeout. Metadata is
 * validated structurally (the issuer must match exactly, endpoints must be HTTPS, S256 must be
 * offered). Tokens are validated before use, never logged, and never placed in error messages;
 * error messages carry only an allow-listed OAuth error code, never the response body.
 *
 * Network access is injectable, so every rule here is unit-testable without a network.
 */

export const OAUTH_TIMEOUT_MS = 10_000
export const OAUTH_MAX_RESPONSE_BYTES = 64 * 1024
export const OAUTH_MAX_TOKEN_LENGTH = 8 * 1024
export const OAUTH_DEFAULT_EXPIRES_IN = 3600
export const OAUTH_MIN_EXPIRES_IN = 30
export const OAUTH_MAX_EXPIRES_IN = 24 * 3600

export type OAuthFetch = (url: string, init: RequestInit) => Promise<Response>
export interface OAuthDeps { fetchImpl?: OAuthFetch; timeoutMs?: number; signal?: AbortSignal }

export class McpOAuthError extends Error {
  constructor(message: string, readonly kind: 'discovery' | 'registration' | 'exchange' | 'refresh' | 'invalid_state' | 'unsupported', readonly oauthError?: string) {
    super(message)
    this.name = 'McpOAuthError'
  }
}

const OAUTH_ERROR_CODES = new Set(['invalid_request', 'invalid_client', 'invalid_grant', 'unauthorized_client', 'unsupported_grant_type', 'invalid_scope', 'access_denied', 'server_error', 'temporarily_unavailable', 'invalid_redirect_uri', 'invalid_client_metadata'])
/** Only a known OAuth error code is ever surfaced; anything else becomes a generic failure. */
export function safeOAuthErrorCode(value: unknown): string | undefined {
  return typeof value === 'string' && OAUTH_ERROR_CODES.has(value) ? value : undefined
}

export interface OAuthMetadata {
  /** The protected resource identifier sent as `resource` (RFC 8707). */
  resource: string
  issuer: string
  authorizationEndpoint: string
  tokenEndpoint: string
  registrationEndpoint: string | null
  scopesSupported: string[]
  tokenAuthMethods: string[]
  /** The server says it adds `iss` to the authorization response (RFC 9207). */
  issParameterSupported: boolean
}

export interface OAuthClient { clientId: string; clientSecret: string | null }
export interface OAuthTokens { accessToken: string; refreshToken: string | null; expiresAt: number; scope: string | null }

const hasControl = (v: string) => /[\u0000-\u001F\u007F\s]/.test(v)

function httpsUrl(value: unknown, what: string, kind: McpOAuthError['kind'] = 'discovery'): string {
  if (typeof value !== 'string' || value.length > 2048 || hasControl(value)) throw new McpOAuthError(`Invalid ${what}`, kind)
  let url: URL
  try { url = new URL(value) } catch { throw new McpOAuthError(`Invalid ${what}`, kind) }
  if (url.protocol !== 'https:' || url.username || url.password || url.hash) throw new McpOAuthError(`${what} must be an https address`, kind)
  return url.toString()
}

async function oauthFetch(url: string, init: RequestInit, deps: OAuthDeps, kind: McpOAuthError['kind']): Promise<Response> {
  const fetchImpl: OAuthFetch = deps.fetchImpl ?? ((u, i) => safeFetch(u, i))
  const timeout = AbortSignal.timeout(deps.timeoutMs ?? OAUTH_TIMEOUT_MS)
  try {
    const response = await fetchImpl(url, { ...init, signal: deps.signal ? AbortSignal.any([timeout, deps.signal]) : timeout })
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel().catch(() => undefined)
      throw new McpOAuthError('The authorization server tried to redirect, which is not allowed', kind)
    }
    return response
  } catch (error) {
    if (error instanceof McpOAuthError) throw error
    throw new McpOAuthError('Could not reach the authorization server', kind)
  }
}

async function readJson(response: Response, kind: McpOAuthError['kind']): Promise<Record<string, unknown>> {
  let text: string
  try { text = await readCapped(response, OAUTH_MAX_RESPONSE_BYTES) } catch { throw new McpOAuthError('The authorization server sent a response that is too large', kind) }
  try {
    const parsed = JSON.parse(text)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>
  } catch { /* fall through */ }
  throw new McpOAuthError('The authorization server sent an invalid response', kind)
}

// ── Discovery ──────────────────────────────────────────

/** Read `resource_metadata` from a `WWW-Authenticate` challenge, only if it is an https URL. */
export function parseResourceMetadataUrl(header: string | null): string | null {
  if (!header || header.length > 4096) return null
  const match = /(?:^|[\s,])resource_metadata\s*=\s*(?:"([^"]*)"|([^\s,]+))/i.exec(header)
  const value = match?.[1] ?? match?.[2]
  if (!value) return null
  try { return httpsUrl(value, 'resource metadata address') } catch { return null }
}

/** The canonical resource identifier: https, lower-case host, no fragment, no credentials. */
export function canonicalResource(serverUrl: string): string {
  const url = new URL(httpsUrl(serverUrl, 'server address'))
  return url.toString()
}

function wellKnownCandidates(base: URL, name: string, openIdVariant = false): string[] {
  const path = base.pathname.replace(/\/+$/, '')
  const list = [`${base.origin}/.well-known/${name}${path}`]
  if (openIdVariant && path) list.push(`${base.origin}${path}/.well-known/${name}`)
  if (path) list.push(`${base.origin}/.well-known/${name}`)
  return [...new Set(list)]
}

async function firstJson(candidates: string[], deps: OAuthDeps): Promise<Record<string, unknown> | null> {
  for (const candidate of candidates) {
    const response = await oauthFetch(candidate, { method: 'GET', headers: { Accept: 'application/json', 'User-Agent': 'LaylaFlow-MCP-Client/1.0' } }, deps, 'discovery')
    if (response.ok) return readJson(response, 'discovery')
    await response.body?.cancel().catch(() => undefined)
  }
  return null
}

/** Ask the server (without credentials) and use its challenge, if it gives one. */
async function metadataUrlFromChallenge(serverUrl: string, deps: OAuthDeps): Promise<string | null> {
  try {
    const response = await oauthFetch(serverUrl, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'User-Agent': 'LaylaFlow-MCP-Client/1.0' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'flowpilot', version: '1.0.0' } } }),
    }, deps, 'discovery')
    await response.body?.cancel().catch(() => undefined)
    return response.status === 401 ? parseResourceMetadataUrl(response.headers.get('www-authenticate')) : null
  } catch { return null }
}

/**
 * Find how to sign in to a server: protected resource metadata, then the authorization server's
 * metadata. Fails closed: if the metadata does not clearly describe a safe flow, nothing is used.
 */
export async function discoverOAuthMetadata(serverUrl: string, deps: OAuthDeps = {}): Promise<OAuthMetadata> {
  const resourceUrl = new URL(canonicalResource(serverUrl))
  const fromChallenge = await metadataUrlFromChallenge(resourceUrl.toString(), deps)
  const resourceDoc = fromChallenge
    ? await firstJson([fromChallenge], deps)
    : await firstJson(wellKnownCandidates(resourceUrl, 'oauth-protected-resource'), deps)
  if (!resourceDoc) throw new McpOAuthError('This server does not describe how to sign in (no protected resource metadata)', 'discovery')

  // The document must be about THIS server: same origin, and covering the server's path.
  let resource: URL
  try { resource = new URL(httpsUrl(resourceDoc.resource, 'resource identifier')) } catch (error) { throw error instanceof McpOAuthError ? error : new McpOAuthError('Invalid resource identifier', 'discovery') }
  const resourcePath = resource.pathname.replace(/\/+$/, '')
  if (resource.origin !== resourceUrl.origin || !(resourceUrl.pathname === resource.pathname || resourceUrl.pathname.startsWith(`${resourcePath}/`) || resourcePath === '')) {
    throw new McpOAuthError('The sign-in metadata belongs to a different resource', 'discovery')
  }
  const servers = Array.isArray(resourceDoc.authorization_servers) ? resourceDoc.authorization_servers.filter((v): v is string => typeof v === 'string').slice(0, 5) : []
  if (servers.length === 0) throw new McpOAuthError('The server names no authorization server', 'discovery')

  let lastError: McpOAuthError | null = null
  for (const issuerRaw of servers) {
    try {
      const issuer = httpsUrl(issuerRaw, 'issuer')
      const issuerUrl = new URL(issuer)
      const doc = await firstJson([
        ...wellKnownCandidates(issuerUrl, 'oauth-authorization-server'),
        ...wellKnownCandidates(issuerUrl, 'openid-configuration', true),
      ], deps)
      if (!doc) throw new McpOAuthError('The authorization server publishes no metadata', 'discovery')
      // Mix-up defence: the issuer in the document must be exactly the one we asked about.
      if (typeof doc.issuer !== 'string' || doc.issuer.replace(/\/+$/, '') !== issuer.replace(/\/+$/, '')) {
        throw new McpOAuthError('The authorization server metadata names a different issuer', 'discovery')
      }
      const methods = Array.isArray(doc.code_challenge_methods_supported) ? doc.code_challenge_methods_supported : []
      if (!methods.includes('S256')) throw new McpOAuthError('The authorization server does not support PKCE (S256)', 'unsupported')
      const grants = Array.isArray(doc.grant_types_supported) ? doc.grant_types_supported : ['authorization_code']
      if (!grants.includes('authorization_code')) throw new McpOAuthError('The authorization server does not support the authorization code flow', 'unsupported')
      const authorizationEndpoint = httpsUrl(doc.authorization_endpoint, 'authorization endpoint')
      const tokenEndpoint = httpsUrl(doc.token_endpoint, 'token endpoint')
      const registrationEndpoint = doc.registration_endpoint === undefined ? null : httpsUrl(doc.registration_endpoint, 'registration endpoint')
      return {
        resource: resourceUrl.toString(), issuer: issuer.replace(/\/+$/, ''), authorizationEndpoint, tokenEndpoint, registrationEndpoint,
        scopesSupported: Array.isArray(doc.scopes_supported) ? doc.scopes_supported.filter((v): v is string => typeof v === 'string' && /^[\x21\x23-\x5B\x5D-\x7E]{1,100}$/.test(v)).slice(0, 50) : [],
        tokenAuthMethods: Array.isArray(doc.token_endpoint_auth_methods_supported) ? doc.token_endpoint_auth_methods_supported.filter((v): v is string => typeof v === 'string').slice(0, 10) : ['client_secret_basic'],
        issParameterSupported: doc.authorization_response_iss_parameter_supported === true,
      }
    } catch (error) {
      lastError = error instanceof McpOAuthError ? error : new McpOAuthError('Invalid authorization server metadata', 'discovery')
    }
  }
  throw lastError ?? new McpOAuthError('No usable authorization server', 'discovery')
}

// ── Client registration ────────────────────────────────

function cleanClientValue(value: unknown, what: string): string {
  if (typeof value !== 'string' || value.length < 1 || value.length > 512 || hasControl(value)) throw new McpOAuthError(`The authorization server returned an invalid ${what}`, 'registration')
  return value
}

/** Dynamic client registration (RFC 7591) as a public client using PKCE. */
export async function registerOAuthClient(meta: OAuthMetadata, redirectUri: string, deps: OAuthDeps = {}): Promise<OAuthClient> {
  if (!meta.registrationEndpoint) throw new McpOAuthError('This server does not offer automatic client registration. Enter a client ID from the provider instead.', 'registration')
  const response = await oauthFetch(meta.registrationEndpoint, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': 'LaylaFlow-MCP-Client/1.0' },
    body: JSON.stringify({ client_name: 'LaylaFlow', redirect_uris: [redirectUri], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' }),
  }, deps, 'registration')
  if (!response.ok) {
    const body = await readJson(response, 'registration').catch(() => ({} as Record<string, unknown>))
    throw new McpOAuthError('The authorization server refused to register LaylaFlow', 'registration', safeOAuthErrorCode(body.error))
  }
  const body = await readJson(response, 'registration')
  const redirects = Array.isArray(body.redirect_uris) ? body.redirect_uris : null
  if (redirects && !redirects.includes(redirectUri)) throw new McpOAuthError('The authorization server registered a different redirect address', 'registration')
  return {
    clientId: cleanClientValue(body.client_id, 'client ID'),
    clientSecret: body.client_secret === undefined || body.client_secret === null ? null : cleanClientValue(body.client_secret, 'client secret'),
  }
}

// ── PKCE and authorization URL ─────────────────────────

const b64url = (buffer: Buffer) => buffer.toString('base64url')
export function createPkce(): { verifier: string; challenge: string } {
  const verifier = b64url(crypto.randomBytes(32))
  return { verifier, challenge: b64url(crypto.createHash('sha256').update(verifier).digest()) }
}
export function createOAuthState(): string { return b64url(crypto.randomBytes(32)) }

export function buildOAuthAuthorizationUrl(input: { meta: OAuthMetadata; clientId: string; redirectUri: string; state: string; challenge: string; scope?: string | null }): string {
  const url = new URL(input.meta.authorizationEndpoint)
  url.searchParams.set('response_type', 'code')
  url.searchParams.set('client_id', input.clientId)
  url.searchParams.set('redirect_uri', input.redirectUri)
  url.searchParams.set('state', input.state)
  url.searchParams.set('code_challenge', input.challenge)
  url.searchParams.set('code_challenge_method', 'S256')
  url.searchParams.set('resource', input.meta.resource)
  if (input.scope) url.searchParams.set('scope', input.scope)
  return url.toString()
}

/**
 * Checks on the redirect back from the authorization server. `state` is compared in constant time
 * by the caller's lookup; here: an error response is surfaced safely, and the issuer parameter
 * (RFC 9207) must match when present or required, which defeats mix-up attacks.
 */
export function checkAuthorizationResponse(meta: OAuthMetadata, params: { code?: string | null; error?: string | null; iss?: string | null }): { code: string } {
  if (params.error) throw new McpOAuthError('Sign-in was not completed', 'exchange', safeOAuthErrorCode(params.error) ?? (params.error === 'access_denied' ? 'access_denied' : undefined))
  if (params.iss != null && params.iss.replace(/\/+$/, '') !== meta.issuer) throw new McpOAuthError('The sign-in response came from a different authorization server', 'invalid_state')
  if (meta.issParameterSupported && params.iss == null) throw new McpOAuthError('The sign-in response did not identify its authorization server', 'invalid_state')
  if (!params.code || params.code.length > 4096 || hasControl(params.code)) throw new McpOAuthError('The sign-in response had no valid code', 'exchange')
  return { code: params.code }
}

// ── Token exchange and refresh ─────────────────────────

function clientAuth(meta: OAuthMetadata, client: OAuthClient, form: URLSearchParams, headers: Record<string, string>): void {
  if (!client.clientSecret) { form.set('client_id', client.clientId); return }
  if (meta.tokenAuthMethods.includes('client_secret_basic') || !meta.tokenAuthMethods.includes('client_secret_post')) {
    headers.Authorization = `Basic ${Buffer.from(`${encodeURIComponent(client.clientId)}:${encodeURIComponent(client.clientSecret)}`).toString('base64')}`
  } else {
    form.set('client_id', client.clientId); form.set('client_secret', client.clientSecret)
  }
}

export function parseTokenResponse(body: Record<string, unknown>, kind: 'exchange' | 'refresh', now: number = Date.now()): OAuthTokens {
  const access = body.access_token
  if (typeof access !== 'string' || access.length < 1 || access.length > OAUTH_MAX_TOKEN_LENGTH || hasControl(access)) throw new McpOAuthError('The authorization server returned an invalid access token', kind)
  if (typeof body.token_type !== 'string' || body.token_type.toLowerCase() !== 'bearer') throw new McpOAuthError('The authorization server returned an unsupported token type', kind)
  const refresh = body.refresh_token
  if (refresh !== undefined && refresh !== null && (typeof refresh !== 'string' || refresh.length < 1 || refresh.length > OAUTH_MAX_TOKEN_LENGTH || hasControl(refresh))) throw new McpOAuthError('The authorization server returned an invalid refresh token', kind)
  let seconds = OAUTH_DEFAULT_EXPIRES_IN
  if (body.expires_in !== undefined) {
    if (typeof body.expires_in !== 'number' || !Number.isFinite(body.expires_in)) throw new McpOAuthError('The authorization server returned an invalid expiry', kind)
    seconds = Math.min(OAUTH_MAX_EXPIRES_IN, Math.max(OAUTH_MIN_EXPIRES_IN, Math.floor(body.expires_in)))
  }
  const scope = typeof body.scope === 'string' && body.scope.length <= 1000 && !/[\u0000-\u001F\u007F]/.test(body.scope) ? body.scope : null
  return { accessToken: access, refreshToken: typeof refresh === 'string' ? refresh : null, expiresAt: now + seconds * 1000, scope }
}

async function tokenRequest(meta: OAuthMetadata, client: OAuthClient, form: URLSearchParams, kind: 'exchange' | 'refresh', deps: OAuthDeps): Promise<OAuthTokens> {
  const headers: Record<string, string> = { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json', 'User-Agent': 'LaylaFlow-MCP-Client/1.0' }
  form.set('resource', meta.resource)
  clientAuth(meta, client, form, headers)
  const response = await oauthFetch(meta.tokenEndpoint, { method: 'POST', headers, body: form.toString() }, deps, kind)
  const body = await readJson(response, kind).catch((error) => { if (response.ok) throw error; return {} as Record<string, unknown> })
  if (!response.ok) throw new McpOAuthError(kind === 'refresh' ? 'The sign-in could not be renewed' : 'The authorization server refused the sign-in', kind, safeOAuthErrorCode(body.error))
  return parseTokenResponse(body, kind)
}

export function exchangeAuthorizationCode(input: { meta: OAuthMetadata; client: OAuthClient; code: string; verifier: string; redirectUri: string }, deps: OAuthDeps = {}): Promise<OAuthTokens> {
  const form = new URLSearchParams({ grant_type: 'authorization_code', code: input.code, redirect_uri: input.redirectUri, code_verifier: input.verifier })
  return tokenRequest(input.meta, input.client, form, 'exchange', deps)
}

export async function refreshAccessToken(input: { meta: OAuthMetadata; client: OAuthClient; refreshToken: string }, deps: OAuthDeps = {}): Promise<OAuthTokens> {
  const form = new URLSearchParams({ grant_type: 'refresh_token', refresh_token: input.refreshToken })
  const tokens = await tokenRequest(input.meta, input.client, form, 'refresh', deps)
  // A server that does not rotate the refresh token keeps the old one valid.
  return { ...tokens, refreshToken: tokens.refreshToken ?? input.refreshToken }
}

/** True when the access token is expired or about to be (skew of 60 seconds). */
export function accessTokenNeedsRefresh(expiresAt: number, now: number = Date.now()): boolean {
  return !Number.isFinite(expiresAt) || expiresAt - 60_000 <= now
}
