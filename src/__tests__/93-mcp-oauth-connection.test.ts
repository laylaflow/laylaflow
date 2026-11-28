import { describe, expect, test } from 'bun:test'
import { getMcpAccessToken, RECONNECT_MESSAGE, type OAuthConnectionDeps, type OAuthConnectionRow, type OAuthConnectionStore } from '@/services/mcp-oauth-connection'
import { McpClientError } from '@/services/mcp-client'
import { McpOAuthError } from '@/services/mcp-oauth'

const URL_A = 'https://mcp.example.com/mcp'
const T0 = 1_000_000_000_000

function world(over: Partial<OAuthConnectionRow> = {}, tokens: Record<string, unknown> = { accessToken: 'at-old', refreshToken: 'rt-old' }) {
  let clock = T0
  const state = {
    row: {
      server_id: 'mcp-1', org_id: 'o1', server_url: URL_A, issuer: 'https://auth.example.com', authorization_endpoint: 'https://auth.example.com/a', token_endpoint: 'https://auth.example.com/t',
      resource: URL_A, token_auth_methods: [], client_id: 'cid', encrypted_client_secret: null, encrypted_tokens: 'ENC:' + JSON.stringify(tokens),
      access_token_expires_at: new Date(T0 - 1000).toISOString(), token_version: 0, status: 'connected' as const, ...over,
    } as OAuthConnectionRow,
    lockUntil: 0, refreshCalls: 0, refreshedWith: [] as string[], unlocks: 0,
  }
  const store: OAuthConnectionStore = {
    async load(org, id) { return state.row.org_id === org && state.row.server_id === id ? { ...state.row } : null },
    async tryLock(_id, version, until, now) {
      if (state.row.token_version !== version || state.lockUntil > now.getTime()) return false
      state.lockUntil = until.getTime(); return true
    },
    async saveTokens(_id, version, enc, expiresAt) {
      if (state.row.token_version !== version) return false
      state.row = { ...state.row, encrypted_tokens: enc, access_token_expires_at: expiresAt.toISOString(), token_version: version + 1, status: 'connected' }; state.lockUntil = 0; return true
    },
    async unlock() { state.unlocks++; state.lockUntil = 0 },
    async markNeedsReconnect(_id, version) { if (state.row.token_version === version) state.row = { ...state.row, status: 'needs_reconnect', encrypted_tokens: null, access_token_expires_at: null }; state.lockUntil = 0 },
  }
  let refreshImpl: (rt: string) => Promise<any> = async (_rt) => ({ accessToken: 'at-new', refreshToken: 'rt-new', expiresAt: clock + 3600_000, scope: null })
  const deps: OAuthConnectionDeps = {
    store,
    decrypt: async (e) => { if (!e.startsWith('ENC:')) throw new Error('bad'); return JSON.parse(e.slice(4)) },
    encrypt: (d) => 'ENC:' + JSON.stringify(d),
    refresh: (async (input: any) => { state.refreshCalls++; state.refreshedWith.push(input.refreshToken); await Promise.resolve(); return refreshImpl(input.refreshToken) }) as any,
    now: () => clock,
    sleep: async (ms) => { clock += ms; await Promise.resolve() },
  }
  return { state, deps, setRefresh: (f: typeof refreshImpl) => { refreshImpl = f }, tick: (ms: number) => { clock += ms } }
}
const srv = { id: 'mcp-1', server_url: URL_A }

describe('getMcpAccessToken', () => {
  test('a valid token is returned without any refresh', async () => {
    const w = world({ access_token_expires_at: new Date(T0 + 3600_000).toISOString() })
    expect(await getMcpAccessToken('o1', srv, w.deps)).toBe('at-old')
    expect(w.state.refreshCalls).toBe(0)
  })
  test('an expired token is refreshed, saved and the version moves on', async () => {
    const w = world()
    expect(await getMcpAccessToken('o1', srv, w.deps)).toBe('at-new')
    expect(w.state.refreshedWith).toEqual(['rt-old'])
    expect(w.state.row.token_version).toBe(1)
    expect(await getMcpAccessToken('o1', srv, w.deps)).toBe('at-new')
    expect(w.state.refreshCalls).toBe(1)
  })
  test('many concurrent callers cause exactly one refresh (rotating refresh tokens stay valid)', async () => {
    const w = world()
    const results = await Promise.all(Array.from({ length: 8 }, () => getMcpAccessToken('o1', srv, w.deps)))
    expect(new Set(results)).toEqual(new Set(['at-new']))
    expect(w.state.refreshCalls).toBe(1)
    expect(w.state.refreshedWith).toEqual(['rt-old'])
  })
  test('a revoked refresh token marks the connection as needing reconnect and clears tokens', async () => {
    const w = world(); w.setRefresh(async () => { throw new McpOAuthError('x', 'refresh', 'invalid_grant') })
    const e = await getMcpAccessToken('o1', srv, w.deps).catch((x) => x)
    expect(e).toBeInstanceOf(McpClientError); expect(e.kind).toBe('auth')
    expect(w.state.row.status).toBe('needs_reconnect'); expect(w.state.row.encrypted_tokens).toBeNull()
    expect((await getMcpAccessToken('o1', srv, w.deps).catch((x) => x)).message).toBe(RECONNECT_MESSAGE)
  })
  test('a temporary failure keeps the connection and releases the lock', async () => {
    const w = world(); w.setRefresh(async () => { throw new McpOAuthError('Could not reach the authorization server', 'refresh') })
    const e = await getMcpAccessToken('o1', srv, w.deps).catch((x) => x)
    expect(e.kind).toBe('remote')
    expect(w.state.row.status).toBe('connected'); expect(w.state.row.encrypted_tokens).not.toBeNull(); expect(w.state.lockUntil).toBe(0)
  })
  test('no refresh token and an expired access token needs reconnect', async () => {
    const w = world({}, { accessToken: 'a' })
    expect((await getMcpAccessToken('o1', srv, w.deps).catch((x) => x)).kind).toBe('auth')
    expect(w.state.row.status).toBe('needs_reconnect')
  })
  test('a connection made for another URL is never used', async () => {
    const w = world({ access_token_expires_at: new Date(T0 + 3600_000).toISOString() })
    expect((await getMcpAccessToken('o1', { id: 'mcp-1', server_url: 'https://other.example.com/mcp' }, w.deps).catch((x) => x)).message).toBe(RECONNECT_MESSAGE)
  })
  test('another organization cannot use the connection', async () => {
    const w = world({ access_token_expires_at: new Date(T0 + 3600_000).toISOString() })
    expect((await getMcpAccessToken('o2', srv, w.deps).catch((x) => x)).kind).toBe('auth')
  })
  test('unreadable stored tokens fail with a safe message that has no token text', async () => {
    const w = world({ encrypted_tokens: 'garbage' })
    const e = await getMcpAccessToken('o1', srv, w.deps).catch((x) => x)
    expect(e.kind).toBe('auth'); expect(e.message).not.toContain('garbage')
  })
  test('a stale writer cannot overwrite newer tokens: it starts over with what is stored', async () => {
    const w = world()
    w.setRefresh(async () => {
      // while we were refreshing, someone reconnected: tokens and version changed
      w.state.row = { ...w.state.row, encrypted_tokens: 'ENC:' + JSON.stringify({ accessToken: 'at-reconnected', refreshToken: 'rt-r' }), access_token_expires_at: new Date(T0 + 3600_000).toISOString(), token_version: 5 }
      return { accessToken: 'at-stale', refreshToken: 'rt-stale', expiresAt: T0 + 3600_000, scope: null }
    })
    expect(await getMcpAccessToken('o1', srv, w.deps)).toBe('at-reconnected')
    expect(w.state.row.token_version).toBe(5)
  })
  test('waiting for a stuck refresher times out instead of hanging', async () => {
    const w = world(); w.state.lockUntil = T0 + 10 * 60_000
    const e = await getMcpAccessToken('o1', srv, w.deps).catch((x) => x)
    expect(e.kind).toBe('remote'); expect(e.message).toContain('Timed out')
    expect(w.state.refreshCalls).toBe(0)
  })
  test('the refresh token is never placed in an error message', async () => {
    const w = world(); w.setRefresh(async () => { throw new McpOAuthError('The sign-in could not be renewed', 'refresh', 'invalid_grant') })
    expect((await getMcpAccessToken('o1', srv, w.deps).catch((x) => x)).message).not.toContain('rt-old')
  })
})
