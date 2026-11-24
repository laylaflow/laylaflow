import { createHash } from 'node:crypto'
import { describe, expect, test } from 'bun:test'
import { createOAuthServer, isAcceptableRedirectUri, OAuthError, parseScopes, type OAuthServerStore, type RefreshRow, type CodeRow } from '@/services/mcp-oauth-server'

const sha = (v: string) => createHash('sha256').update(v).digest('hex')

function makeStore(role: string | null = 'owner') {
  const clients = new Map<string, any>()
  const codes = new Map<string, CodeRow & { used: boolean; expiresAt: string }>()
  const apiTokens = new Map<string, { revoked: boolean; hash: string; scopes: string[]; expiresAt: string }>()
  const refresh = new Map<string, RefreshRow & { hash: string }>()
  const audits: string[] = []
  let roleNow = role
  let seq = 0
  const store: OAuthServerStore = {
    async insertClient(c) { clients.set(c.id, c) },
    async getClient(id) { return clients.get(id) ?? null },
    async insertCode(r) { codes.set(r.codeHash, { ...r, used: false }) },
    async claimCode(h, nowIso) { const c = codes.get(h); if (!c || c.used || c.expiresAt <= nowIso) return null; c.used = true; return c },
    async insertApiToken(r) { const id = `at-${++seq}`; apiTokens.set(id, { revoked: false, hash: r.tokenHash, scopes: r.scopes, expiresAt: r.expiresAt }); return id },
    async apiTokenIsLive(id) { const t = apiTokens.get(id); return !!t && !t.revoked },
    async revokeApiTokens(ids) { for (const id of ids) { const t = apiTokens.get(id); if (t) t.revoked = true } },
    async insertRefresh(r) { refresh.set(r.tokenHash, { hash: r.tokenHash, familyId: r.familyId, clientId: r.clientId, userId: r.userId, orgId: r.orgId, scopes: r.scopes, apiTokenId: r.apiTokenId, usedAt: null, revokedAt: null, expiresAt: r.expiresAt }) },
    async getRefresh(h) { return refresh.get(h) ?? null },
    async claimRefresh(h, nowIso) { const r = refresh.get(h); if (!r || r.usedAt || r.revokedAt || r.expiresAt <= nowIso) return null; r.usedAt = nowIso; return r },
    async revokeFamily(f, nowIso) { for (const r of refresh.values()) if (r.familyId === f) { r.revokedAt = nowIso; if (r.apiTokenId) { const t = apiTokens.get(r.apiTokenId); if (t) t.revoked = true } } },
    async getRole() { return roleNow },
    async audit(e) { audits.push(e.action) },
  }
  return { store, clients, codes, apiTokens, refresh, audits, setRole(r: string | null) { roleNow = r } }
}

const verifier = 'v'.repeat(50)
const challenge = createHash('sha256').update(verifier).digest('base64url')
const redirect = 'https://claude.ai/api/mcp/auth_callback'

async function setup(role: string | null = 'owner', clock?: { t: number }) {
  const h = makeStore(role)
  const server = createOAuthServer(h.store, () => clock?.t ?? Date.now())
  const reg = await server.registerClient({ client_name: 'Claude', redirect_uris: [redirect] }) as any
  const code = await server.issueCode({ userId: 'u1', orgId: 'org-a', clientId: reg.client_id, redirectUri: redirect, codeChallenge: challenge, grantedScopes: ['mcp:access', 'workflows:write'] })
  return { ...h, server, clientId: reg.client_id as string, code }
}

describe('redirect and scope rules', () => {
  test('https only, plain http only for loopback, no credentials or fragments', () => {
    expect(isAcceptableRedirectUri('https://claude.ai/cb')).toBe(true)
    expect(isAcceptableRedirectUri('http://localhost:33418/cb')).toBe(true)
    expect(isAcceptableRedirectUri('http://example.com/cb')).toBe(false)
    expect(isAcceptableRedirectUri('https://u:p@example.com/cb')).toBe(false)
    expect(isAcceptableRedirectUri('https://example.com/cb#x')).toBe(false)
    expect(isAcceptableRedirectUri('javascript:alert(1)')).toBe(false)
  })
  test('default scopes build but do not run; unknown scopes are refused; mcp:access is always present', () => {
    expect(parseScopes(undefined)).not.toContain('mcp:execute')
    expect(parseScopes('workflows:read')).toEqual(['mcp:access', 'workflows:read'])
    expect(() => parseScopes('workflows:read admin:all')).toThrow('Scope not allowed')
    expect(() => parseScopes('credentials:write')).toThrow()
  })
})

describe('registration', () => {
  test('only public clients with safe redirects', async () => {
    const { server } = await setup()
    await expect(server.registerClient({ redirect_uris: ['http://evil.example/cb'] })).rejects.toThrow('redirect_uris')
    await expect(server.registerClient({ redirect_uris: [] })).rejects.toThrow()
    await expect(server.registerClient({ redirect_uris: [redirect], token_endpoint_auth_method: 'client_secret_basic' })).rejects.toThrow('public clients')
    const ok = await server.registerClient({ client_name: 'Bad\nName\u0000', redirect_uris: [redirect] }) as any
    expect(ok.client_name).toBe('Bad Name')
    expect(ok.client_id.startsWith('mcpc_')).toBe(true)
  })
})

describe('authorization request', () => {
  test('exact redirect match, S256 PKCE and response_type code are required', async () => {
    const { server, clientId } = await setup()
    const base = { clientId, redirectUri: redirect, responseType: 'code', codeChallenge: challenge, codeChallengeMethod: 'S256' }
    expect((await server.describeAuthorization(base)).client.clientName).toBe('Claude')
    await expect(server.describeAuthorization({ ...base, redirectUri: 'https://evil.example/cb' })).rejects.toThrow('not registered')
    await expect(server.describeAuthorization({ ...base, codeChallengeMethod: 'plain' })).rejects.toThrow('PKCE')
    await expect(server.describeAuthorization({ ...base, codeChallenge: 'short' })).rejects.toThrow('PKCE')
    await expect(server.describeAuthorization({ ...base, responseType: 'token' })).rejects.toThrow('response_type')
    await expect(server.describeAuthorization({ ...base, clientId: 'nope' })).rejects.toThrow('Unknown app')
  })
  test('only an owner or admin can approve', async () => {
    const { server, clientId } = await setup()
    const member = makeStore('member')
    const s2 = createOAuthServer(member.store)
    const reg = await s2.registerClient({ redirect_uris: [redirect] }) as any
    await expect(s2.issueCode({ userId: 'u', orgId: 'o', clientId: reg.client_id, redirectUri: redirect, codeChallenge: challenge, grantedScopes: [] })).rejects.toThrow('owner or admin')
    expect(clientId).toBeTruthy(); expect(server).toBeTruthy()
  })
})

describe('code exchange', () => {
  test('returns a one hour token and a refresh token, stores only digests, requires approval for runs', async () => {
    const { server, clientId, code, apiTokens, codes } = await setup()
    expect([...codes.keys()]).toEqual([sha(code)])
    const t = await server.exchangeCode({ code, clientId, redirectUri: redirect, codeVerifier: verifier }) as any
    expect(t.access_token.startsWith('lf_live_')).toBe(true)
    expect(/^lf_live_[A-Za-z0-9_-]{40,}$/.test(t.access_token)).toBe(true)
    expect(t.expires_in).toBe(3600)
    expect(t.scope).toBe('mcp:access workflows:write')
    expect([...apiTokens.values()].some(x => x.hash === sha(t.access_token))).toBe(true)
  })
  test('a code works once', async () => {
    const { server, clientId, code } = await setup()
    await server.exchangeCode({ code, clientId, redirectUri: redirect, codeVerifier: verifier })
    await expect(server.exchangeCode({ code, clientId, redirectUri: redirect, codeVerifier: verifier })).rejects.toThrow('already used')
  })
  test('wrong verifier, wrong client, wrong redirect and expired codes are refused', async () => {
    const a = await setup()
    await expect(a.server.exchangeCode({ code: a.code, clientId: a.clientId, redirectUri: redirect, codeVerifier: 'x'.repeat(50) })).rejects.toThrow('verifier')
    const b = await setup()
    await expect(b.server.exchangeCode({ code: b.code, clientId: 'other', redirectUri: redirect, codeVerifier: verifier })).rejects.toThrow('different app')
    const c = await setup()
    await expect(c.server.exchangeCode({ code: c.code, clientId: c.clientId, redirectUri: 'https://other.example/cb', codeVerifier: verifier })).rejects.toThrow('different app')
    const clock = { t: Date.now() }
    const d = await setup('owner', clock)
    clock.t += 6 * 60 * 1000
    await expect(d.server.exchangeCode({ code: d.code, clientId: d.clientId, redirectUri: redirect, codeVerifier: verifier })).rejects.toThrow('expired')
    await expect(d.server.exchangeCode({ code: d.code, clientId: d.clientId, redirectUri: redirect, codeVerifier: 'short' })).rejects.toThrow('code_verifier')
  })
  test('refused when the approver lost owner or admin before exchange', async () => {
    const { server, clientId, code, setRole } = await setup()
    setRole('member')
    await expect(server.exchangeCode({ code, clientId, redirectUri: redirect, codeVerifier: verifier })).rejects.toThrow('no longer')
  })
})

describe('refresh', () => {
  test('rotates: the old access token is revoked and the old refresh token is spent', async () => {
    const { server, clientId, code, apiTokens } = await setup()
    const first = await server.exchangeCode({ code, clientId, redirectUri: redirect, codeVerifier: verifier }) as any
    const second = await server.refresh({ refreshToken: first.refresh_token, clientId }) as any
    expect(second.access_token).not.toBe(first.access_token)
    const states = [...apiTokens.values()].map(t => t.revoked)
    expect(states).toEqual([true, false])
  })
  test('reusing a spent refresh token ends the whole family', async () => {
    const { server, clientId, code, apiTokens, audits } = await setup()
    const first = await server.exchangeCode({ code, clientId, redirectUri: redirect, codeVerifier: verifier }) as any
    const second = await server.refresh({ refreshToken: first.refresh_token, clientId }) as any
    await expect(server.refresh({ refreshToken: first.refresh_token, clientId })).rejects.toThrow('already used')
    expect([...apiTokens.values()].every(t => t.revoked)).toBe(true)
    await expect(server.refresh({ refreshToken: second.refresh_token, clientId })).rejects.toThrow()
    expect(audits).toContain('mcp.oauth_refresh_reuse')
  })
  test('disconnecting (revoking the access token) stops renewal', async () => {
    const { server, clientId, code, apiTokens } = await setup()
    const first = await server.exchangeCode({ code, clientId, redirectUri: redirect, codeVerifier: verifier }) as any
    for (const t of apiTokens.values()) t.revoked = true
    await expect(server.refresh({ refreshToken: first.refresh_token, clientId })).rejects.toThrow('disconnected')
  })
  test('another app cannot use the refresh token, and losing the admin role ends it', async () => {
    const a = await setup()
    const t1 = await a.server.exchangeCode({ code: a.code, clientId: a.clientId, redirectUri: redirect, codeVerifier: verifier }) as any
    await expect(a.server.refresh({ refreshToken: t1.refresh_token, clientId: 'someone-else' })).rejects.toThrow('different app')
    const b = await setup()
    const t2 = await b.server.exchangeCode({ code: b.code, clientId: b.clientId, redirectUri: redirect, codeVerifier: verifier }) as any
    b.setRole('member')
    await expect(b.server.refresh({ refreshToken: t2.refresh_token, clientId: b.clientId })).rejects.toThrow('no longer')
    expect(OAuthError).toBeDefined()
  })
})
