import { describe, expect, test } from 'bun:test'
import {
  accessTokenNeedsRefresh, buildOAuthAuthorizationUrl, canonicalResource, checkAuthorizationResponse, createPkce,
  discoverOAuthMetadata, exchangeAuthorizationCode, McpOAuthError, parseResourceMetadataUrl, parseTokenResponse,
  refreshAccessToken, registerOAuthClient, safeOAuthErrorCode, type OAuthFetch, type OAuthMetadata,
} from '@/services/mcp-oauth'
import crypto from 'node:crypto'

const SERVER = 'https://mcp.example.com/mcp'
const ISSUER = 'https://auth.example.com'
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })

function net(routes: Record<string, (init: RequestInit, url: string) => Response>) {
  const calls: Array<{ url: string; init: RequestInit }> = []
  const fetchImpl: OAuthFetch = async (url, init) => {
    calls.push({ url, init })
    const h = routes[url]
    return h ? h(init, url) : new Response('nope', { status: 404 })
  }
  return { fetchImpl, calls }
}

const goodRoutes = () => ({
  [SERVER]: () => new Response('', { status: 401, headers: { 'www-authenticate': 'Bearer resource_metadata="https://mcp.example.com/.well-known/oauth-protected-resource/mcp"' } }),
  'https://mcp.example.com/.well-known/oauth-protected-resource/mcp': () => json({ resource: SERVER, authorization_servers: [ISSUER] }),
  [`${ISSUER}/.well-known/oauth-authorization-server`]: () => json({
    issuer: ISSUER, authorization_endpoint: `${ISSUER}/authorize`, token_endpoint: `${ISSUER}/token`, registration_endpoint: `${ISSUER}/register`,
    code_challenge_methods_supported: ['S256'], grant_types_supported: ['authorization_code', 'refresh_token'], scopes_supported: ['read', 'write'],
  }),
})

const meta: OAuthMetadata = {
  resource: SERVER, issuer: ISSUER, authorizationEndpoint: `${ISSUER}/authorize`, tokenEndpoint: `${ISSUER}/token`, registrationEndpoint: `${ISSUER}/register`,
  scopesSupported: [], tokenAuthMethods: ['client_secret_basic'], issParameterSupported: false,
}

describe('discovery', () => {
  test('happy path via challenge', async () => {
    const { fetchImpl } = net(goodRoutes())
    const m = await discoverOAuthMetadata(SERVER, { fetchImpl })
    expect(m.issuer).toBe(ISSUER)
    expect(m.tokenEndpoint).toBe(`${ISSUER}/token`)
    expect(m.registrationEndpoint).toBe(`${ISSUER}/register`)
    expect(m.scopesSupported).toEqual(['read', 'write'])
  })
  test('falls back to well-known when there is no challenge', async () => {
    const r = goodRoutes(); r[SERVER] = () => new Response('', { status: 401 })
    const { fetchImpl } = net(r)
    expect((await discoverOAuthMetadata(SERVER, { fetchImpl })).issuer).toBe(ISSUER)
  })
  test('rejects http server', async () => {
    await expect(discoverOAuthMetadata('http://mcp.example.com/mcp', { fetchImpl: net({}).fetchImpl })).rejects.toBeInstanceOf(McpOAuthError)
  })
  test('rejects metadata about a different resource (other origin)', async () => {
    const r = goodRoutes(); r['https://mcp.example.com/.well-known/oauth-protected-resource/mcp'] = () => json({ resource: 'https://evil.example.com/mcp', authorization_servers: [ISSUER] })
    await expect(discoverOAuthMetadata(SERVER, { fetchImpl: net(r).fetchImpl })).rejects.toThrow('different resource')
  })
  test('rejects mix-up: issuer in metadata differs from the one asked', async () => {
    const r = goodRoutes(); r[`${ISSUER}/.well-known/oauth-authorization-server`] = () => json({ issuer: 'https://evil.example.com', authorization_endpoint: `${ISSUER}/a`, token_endpoint: `${ISSUER}/t`, code_challenge_methods_supported: ['S256'] })
    await expect(discoverOAuthMetadata(SERVER, { fetchImpl: net(r).fetchImpl })).rejects.toThrow('different issuer')
  })
  test('requires S256', async () => {
    const r = goodRoutes(); r[`${ISSUER}/.well-known/oauth-authorization-server`] = () => json({ issuer: ISSUER, authorization_endpoint: `${ISSUER}/a`, token_endpoint: `${ISSUER}/t`, code_challenge_methods_supported: ['plain'] })
    await expect(discoverOAuthMetadata(SERVER, { fetchImpl: net(r).fetchImpl })).rejects.toThrow('PKCE')
  })
  test('rejects non-https endpoints', async () => {
    const r = goodRoutes(); r[`${ISSUER}/.well-known/oauth-authorization-server`] = () => json({ issuer: ISSUER, authorization_endpoint: 'http://auth.example.com/a', token_endpoint: `${ISSUER}/t`, code_challenge_methods_supported: ['S256'] })
    await expect(discoverOAuthMetadata(SERVER, { fetchImpl: net(r).fetchImpl })).rejects.toThrow('https')
  })
  test('rejects redirects', async () => {
    const r = goodRoutes(); r[`${ISSUER}/.well-known/oauth-authorization-server`] = () => new Response('', { status: 302, headers: { location: 'https://169.254.169.254/' } })
    await expect(discoverOAuthMetadata(SERVER, { fetchImpl: net(r).fetchImpl })).rejects.toThrow()
  })
  test('rejects oversized metadata', async () => {
    const r = goodRoutes(); r[`${ISSUER}/.well-known/oauth-authorization-server`] = () => new Response('{"a":"' + 'x'.repeat(70_000) + '"}', { status: 200 })
    await expect(discoverOAuthMetadata(SERVER, { fetchImpl: net(r).fetchImpl })).rejects.toThrow('too large')
  })
  test('no metadata at all fails closed', async () => {
    await expect(discoverOAuthMetadata(SERVER, { fetchImpl: net({}).fetchImpl })).rejects.toThrow('does not describe')
  })
  test('challenge pointing at http is ignored', () => {
    expect(parseResourceMetadataUrl('Bearer resource_metadata="http://x.example.com/m"')).toBeNull()
    expect(parseResourceMetadataUrl('Bearer resource_metadata="https://x.example.com/m"')).toBe('https://x.example.com/m')
  })
})

describe('registration', () => {
  test('registers a public PKCE client', async () => {
    let sent: any
    const { fetchImpl } = net({ [`${ISSUER}/register`]: (init) => { sent = JSON.parse(String(init.body)); return json({ client_id: 'abc', redirect_uris: ['https://app.example.com/cb'] }, 201) } })
    const c = await registerOAuthClient(meta, 'https://app.example.com/cb', { fetchImpl })
    expect(c).toEqual({ clientId: 'abc', clientSecret: null })
    expect(sent.token_endpoint_auth_method).toBe('none')
    expect(sent.redirect_uris).toEqual(['https://app.example.com/cb'])
  })
  test('no registration endpoint explains manual client ID', async () => {
    await expect(registerOAuthClient({ ...meta, registrationEndpoint: null }, 'https://a/cb', { fetchImpl: net({}).fetchImpl })).rejects.toThrow('client ID')
  })
  test('rejects a different registered redirect', async () => {
    const { fetchImpl } = net({ [`${ISSUER}/register`]: () => json({ client_id: 'abc', redirect_uris: ['https://evil.example.com/cb'] }) })
    await expect(registerOAuthClient(meta, 'https://app.example.com/cb', { fetchImpl })).rejects.toThrow('different redirect')
  })
  test('error body text is never surfaced', async () => {
    const { fetchImpl } = net({ [`${ISSUER}/register`]: () => json({ error: 'invalid_redirect_uri', error_description: 'SECRET-DETAIL' }, 400) })
    const e = await registerOAuthClient(meta, 'https://a/cb', { fetchImpl }).catch((x) => x)
    expect(e.oauthError).toBe('invalid_redirect_uri')
    expect(e.message).not.toContain('SECRET-DETAIL')
  })
})

describe('authorization url and response', () => {
  test('url carries PKCE S256, state, resource, no secret', () => {
    const { verifier, challenge } = createPkce()
    expect(crypto.createHash('sha256').update(verifier).digest('base64url')).toBe(challenge)
    const u = new URL(buildOAuthAuthorizationUrl({ meta, clientId: 'abc', redirectUri: 'https://app/cb', state: 'st', challenge, scope: 'read' }))
    expect(u.searchParams.get('code_challenge_method')).toBe('S256')
    expect(u.searchParams.get('code_challenge')).toBe(challenge)
    expect(u.searchParams.get('resource')).toBe(SERVER)
    expect(u.searchParams.get('state')).toBe('st')
    expect(u.searchParams.get('code_verifier')).toBeNull()
  })
  test('iss mismatch rejected; missing iss rejected only when advertised', () => {
    expect(() => checkAuthorizationResponse(meta, { code: 'c', iss: 'https://evil.example.com' })).toThrow('different authorization server')
    expect(checkAuthorizationResponse(meta, { code: 'c' }).code).toBe('c')
    expect(() => checkAuthorizationResponse({ ...meta, issParameterSupported: true }, { code: 'c' })).toThrow('did not identify')
    expect(checkAuthorizationResponse(meta, { code: 'c', iss: `${ISSUER}/` }).code).toBe('c')
  })
  test('error response and missing code', () => {
    expect(() => checkAuthorizationResponse(meta, { error: 'access_denied' })).toThrow('not completed')
    expect(() => checkAuthorizationResponse(meta, {})).toThrow('no valid code')
    expect(safeOAuthErrorCode('<script>')).toBeUndefined()
  })
})

describe('tokens', () => {
  const client = { clientId: 'abc', clientSecret: null }
  test('exchange sends verifier, redirect, resource, client_id; parses tokens', async () => {
    let form: URLSearchParams | null = null
    const { fetchImpl } = net({ [`${ISSUER}/token`]: (init) => { form = new URLSearchParams(String(init.body)); return json({ access_token: 'at', token_type: 'Bearer', refresh_token: 'rt', expires_in: 600 }) } })
    const t = await exchangeAuthorizationCode({ meta, client, code: 'c', verifier: 'v', redirectUri: 'https://app/cb' }, { fetchImpl })
    expect(t.accessToken).toBe('at'); expect(t.refreshToken).toBe('rt')
    expect(form!.get('code_verifier')).toBe('v'); expect(form!.get('resource')).toBe(SERVER); expect(form!.get('client_id')).toBe('abc')
  })
  test('confidential client uses basic auth', async () => {
    let auth = ''
    const { fetchImpl } = net({ [`${ISSUER}/token`]: (init) => { auth = (init.headers as any).Authorization; return json({ access_token: 'at', token_type: 'bearer' }) } })
    await exchangeAuthorizationCode({ meta, client: { clientId: 'a b', clientSecret: 's:x' }, code: 'c', verifier: 'v', redirectUri: 'https://app/cb' }, { fetchImpl })
    expect(Buffer.from(auth.replace('Basic ', ''), 'base64').toString()).toBe('a%20b:s%3Ax')
  })
  test('failure never leaks body or secrets', async () => {
    const { fetchImpl } = net({ [`${ISSUER}/token`]: () => json({ error: 'invalid_grant', error_description: 'refresh_token=LEAK' }, 400) })
    const e = await refreshAccessToken({ meta, client, refreshToken: 'rt-secret' }, { fetchImpl }).catch((x) => x)
    expect(e.oauthError).toBe('invalid_grant')
    expect(e.message).not.toContain('LEAK'); expect(e.message).not.toContain('rt-secret')
  })
  test('refresh keeps old refresh token when not rotated, uses new when rotated', async () => {
    const a = net({ [`${ISSUER}/token`]: () => json({ access_token: 'n', token_type: 'Bearer' }) })
    expect((await refreshAccessToken({ meta, client, refreshToken: 'old' }, { fetchImpl: a.fetchImpl })).refreshToken).toBe('old')
    const b = net({ [`${ISSUER}/token`]: () => json({ access_token: 'n', token_type: 'Bearer', refresh_token: 'new' }) })
    expect((await refreshAccessToken({ meta, client, refreshToken: 'old' }, { fetchImpl: b.fetchImpl })).refreshToken).toBe('new')
  })
  test('parseTokenResponse rejects bad shapes and clamps expiry', () => {
    expect(() => parseTokenResponse({ token_type: 'Bearer' }, 'exchange')).toThrow('access token')
    expect(() => parseTokenResponse({ access_token: 'a', token_type: 'mac' }, 'exchange')).toThrow('token type')
    expect(() => parseTokenResponse({ access_token: 'a b', token_type: 'Bearer' }, 'exchange')).toThrow('access token')
    expect(() => parseTokenResponse({ access_token: 'a', token_type: 'Bearer', expires_in: 'x' }, 'exchange')).toThrow('expiry')
    expect(parseTokenResponse({ access_token: 'a', token_type: 'Bearer', expires_in: 1e9 }, 'exchange', 0).expiresAt).toBe(24 * 3600 * 1000)
    expect(parseTokenResponse({ access_token: 'a', token_type: 'Bearer', expires_in: 1 }, 'exchange', 0).expiresAt).toBe(30_000)
    expect(parseTokenResponse({ access_token: 'a', token_type: 'Bearer' }, 'exchange', 0).expiresAt).toBe(3600_000)
  })
  test('refresh timing', () => {
    expect(accessTokenNeedsRefresh(1_000_000, 1_000_000 - 61_000)).toBe(false)
    expect(accessTokenNeedsRefresh(1_000_000, 1_000_000 - 59_000)).toBe(true)
    expect(accessTokenNeedsRefresh(NaN)).toBe(true)
  })
  test('canonicalResource rejects credentials and fragments', () => {
    expect(() => canonicalResource('https://u:p@x.example.com/m')).toThrow()
    expect(() => canonicalResource('https://x.example.com/m#f')).toThrow()
  })
})
