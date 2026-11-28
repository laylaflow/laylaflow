import { describe, expect, test } from 'bun:test'
import { completeMcpOAuth, hashState, McpOAuthFlowError, startMcpOAuth, OAUTH_SESSION_TTL_MS, type ConnectionWrite, type FlowDeps, type FlowServer, type SessionRow } from '@/services/mcp-oauth-flow'
import { McpOAuthError, type OAuthMetadata } from '@/services/mcp-oauth'

const URL_A = 'https://mcp.example.com/mcp'
const REDIRECT = 'https://app.example.com/api/v1/mcp-oauth/callback'
const meta: OAuthMetadata = { resource: URL_A, issuer: 'https://auth.example.com', authorizationEndpoint: 'https://auth.example.com/authorize', tokenEndpoint: 'https://auth.example.com/token', registrationEndpoint: 'https://auth.example.com/register', scopesSupported: [], tokenAuthMethods: [], issParameterSupported: false }

function setup(over: { server?: Partial<FlowServer> | null; admin?: boolean } = {}) {
  let clock = 1_700_000_000_000
  const s = {
    server: over.server === null ? null : { id: 'mcp-1', org_id: 'o1', server_url: URL_A, auth_type: 'oauth', status: 'active', ...over.server } as FlowServer,
    admin: over.admin ?? true, sessions: new Map<string, SessionRow>(), saved: [] as ConnectionWrite[], exchangeInput: null as any, registerCalls: 0,
  }
  const deps: FlowDeps = {
    store: {
      async loadServer(o, id) { return s.server && s.server.org_id === o && s.server.id === id ? { ...s.server } : null },
      async loadServerById(id) { return s.server && s.server.id === id ? { ...s.server } : null },
      async isActiveAdmin() { return s.admin },
      async insertSession(row) { s.sessions.set(row.state_hash, row); return true },
      async consumeSession(h, now) { const r = s.sessions.get(h); if (!r || Date.parse(r.expires_at) <= now.getTime()) return null; s.sessions.delete(h); return r },
      async saveConnection(row) { s.saved.push(row); return true },
    },
    oauth: {}, discover: async () => meta,
    register: async () => { s.registerCalls++; return { clientId: 'dyn-client', clientSecret: null } },
    exchange: async (input) => { s.exchangeInput = input; return { accessToken: 'at', refreshToken: 'rt', expiresAt: clock + 3600_000, scope: null } },
    encrypt: (d) => 'ENC:' + JSON.stringify(d), decrypt: async (e) => JSON.parse(e.slice(4)), now: () => clock,
  }
  return { s, deps, tick: (ms: number) => { clock += ms } }
}
const start = (deps: FlowDeps, extra: object = {}) => startMcpOAuth({ orgId: 'o1', userId: 'u1', serverId: 'mcp-1', redirectUri: REDIRECT, ...extra }, deps)
const fails = async (p: Promise<unknown>, status?: number) => { const e = await p.then(() => null, (x) => x); expect(e).toBeInstanceOf(McpOAuthFlowError); if (status) expect(e.status).toBe(status); return e as McpOAuthFlowError }

describe('start', () => {
  test('registers automatically, stores only the hashed state, encrypts the verifier, returns a PKCE URL', async () => {
    const { s, deps } = setup()
    const r = await start(deps)
    const u = new URL(r.authorizationUrl)
    expect(u.searchParams.get('client_id')).toBe('dyn-client')
    expect(u.searchParams.get('code_challenge_method')).toBe('S256')
    expect(u.searchParams.get('state')).toBe(r.state)
    expect(r.issuerHost).toBe('auth.example.com')
    const row = s.sessions.get(hashState(r.state))!
    expect(row.state_hash).not.toBe(r.state)
    expect(JSON.stringify(row)).not.toContain(r.state)
    expect(row.encrypted_verifier.startsWith('ENC:')).toBe(true)
    expect(Date.parse(row.expires_at) - 1_700_000_000_000).toBe(OAUTH_SESSION_TTL_MS)
    expect(row.user_id).toBe('u1')
  })
  test('a manual client ID is used instead of registering; secret is encrypted', async () => {
    const { s, deps } = setup()
    const r = await start(deps, { manualClient: { clientId: 'manual', clientSecret: 'shh' } })
    expect(s.registerCalls).toBe(0)
    expect(new URL(r.authorizationUrl).searchParams.get('client_id')).toBe('manual')
    const row = s.sessions.get(hashState(r.state))!
    expect(row.encrypted_client_secret).toBe('ENC:' + JSON.stringify({ secret: 'shh' }))
    expect(JSON.stringify(row)).not.toContain('"shh"')
  })
  test('non-admins, other-org, wrong auth type and disabled servers are refused', async () => {
    await fails(start(setup({ admin: false }).deps), 403)
    await fails(start(setup({ server: null }).deps), 404)
    await fails(start(setup({ server: { auth_type: 'bearer_token' } }).deps), 409)
    await fails(start(setup({ server: { status: 'disabled' } }).deps), 409)
  })
  test('discovery or registration failures become flow errors with safe messages', async () => {
    const { deps } = setup()
    deps.register = async () => { throw new McpOAuthError('This server does not offer automatic client registration. Enter a client ID from the provider instead.', 'registration') }
    expect((await fails(start(deps), 502)).message).toContain('client ID')
    deps.discover = async () => { throw new Error('TOKEN=abc internal') }
    expect((await fails(start(deps))).message).not.toContain('TOKEN')
  })
})

describe('complete', () => {
  test('exchanges with the stored verifier and client, then stores encrypted tokens for the org', async () => {
    const { s, deps } = setup()
    const r = await start(deps)
    const out = await completeMcpOAuth({ state: r.state, code: 'abc' }, deps)
    expect(out.serverId).toBe('mcp-1')
    expect(s.exchangeInput.code).toBe('abc'); expect(s.exchangeInput.verifier.length).toBeGreaterThan(20)
    expect(s.exchangeInput.client.clientId).toBe('dyn-client'); expect(s.exchangeInput.redirectUri).toBe(REDIRECT)
    expect(s.saved).toHaveLength(1)
    expect(s.saved[0].connected_by).toBe('u1'); expect(s.saved[0].org_id).toBe('o1')
    expect(JSON.parse(s.saved[0].encrypted_tokens.slice(4))).toEqual({ accessToken: 'at', refreshToken: 'rt', scope: null })
  })
  test('the state is single use', async () => {
    const { deps } = setup(); const r = await start(deps)
    await completeMcpOAuth({ state: r.state, code: 'abc' }, deps)
    await fails(completeMcpOAuth({ state: r.state, code: 'abc' }, deps))
  })
  test('an unknown or expired state is refused and nothing is exchanged or saved', async () => {
    const { s, deps, tick } = setup(); const r = await start(deps)
    await fails(completeMcpOAuth({ state: 'x'.repeat(43), code: 'abc' }, deps))
    tick(OAUTH_SESSION_TTL_MS + 1)
    await fails(completeMcpOAuth({ state: r.state, code: 'abc' }, deps))
    expect(s.exchangeInput).toBeNull(); expect(s.saved).toHaveLength(0)
  })
  test('access removed while on the provider screen: nothing is stored', async () => {
    const { s, deps } = setup(); const r = await start(deps); s.admin = false
    await fails(completeMcpOAuth({ state: r.state, code: 'abc' }, deps), 403)
    expect(s.exchangeInput).toBeNull(); expect(s.saved).toHaveLength(0)
  })
  test('server URL changed, or no longer oauth, or deleted: nothing is stored', async () => {
    for (const change of [{ server_url: 'https://other.example.com/mcp' }, { auth_type: 'none' }] as const) {
      const { s, deps } = setup(); const r = await start(deps); Object.assign(s.server!, change)
      await fails(completeMcpOAuth({ state: r.state, code: 'abc' }, deps), 409); expect(s.saved).toHaveLength(0)
    }
    const { s, deps } = setup(); const r = await start(deps); s.server = null
    await fails(completeMcpOAuth({ state: r.state, code: 'abc' }, deps), 409)
  })
  test('provider error or missing code stores nothing; a mismatched issuer is refused', async () => {
    const a = setup(); const ra = await start(a.deps)
    await fails(completeMcpOAuth({ state: ra.state, error: 'access_denied' }, a.deps)); expect(a.s.saved).toHaveLength(0)
    const b = setup(); const rb = await start(b.deps)
    await fails(completeMcpOAuth({ state: rb.state, code: 'abc', iss: 'https://evil.example.com' }, b.deps)); expect(b.s.exchangeInput).toBeNull()
    const c = setup(); const rc = await start(c.deps)
    await fails(completeMcpOAuth({ state: rc.state }, c.deps))
  })
  test('a failed exchange stores nothing and the state is still spent', async () => {
    const { s, deps } = setup(); const r = await start(deps)
    deps.exchange = async () => { throw new McpOAuthError('The authorization server refused the sign-in', 'exchange', 'invalid_grant') }
    await fails(completeMcpOAuth({ state: r.state, code: 'abc' }, deps), 502)
    expect(s.saved).toHaveLength(0); expect(s.sessions.size).toBe(0)
  })
})
