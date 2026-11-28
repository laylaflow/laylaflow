import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { NextRequest } from 'next/server'
import { exportJWK, generateKeyPair, SignJWT } from 'jose'
import { supabaseAdmin } from '@/lib/db'
import { hashState } from '@/services/mcp-oauth-flow'

type Row = Record<string, any>

// ── A tiny in-memory stand-in for supabaseAdmin.from(): filters, update, insert, counts ──
function makeDb(tables: Record<string, Row[]>, opts: { claimError?: string } = {}) {
  const from = (table: string) => {
    const filters: Array<(row: Row) => boolean> = []
    let patch: Row | null = null
    let del = false
    let insertRow: Row | null = null
    let countMode = false
    let head = false
    let limitN = Infinity
    const rows = () => (tables[table] ??= [])
    const matched = () => rows().filter((row) => filters.every((f) => f(row)))
    const run = () => {
      if (del) { const hit = matched(); tables[table] = rows().filter((r) => !hit.includes(r)); return { data: hit, error: null } }
      if (insertRow) { rows().push(insertRow); return { data: [insertRow], error: null } }
      if (patch) {
        if (table === 'mcp_tool_call_requests' && patch.status === 'running' && opts.claimError) return { data: null, error: { message: opts.claimError } }
        const hit = matched(); for (const row of hit) Object.assign(row, patch); return { data: hit, error: null }
      }
      const hit = matched().slice(0, limitN)
      return { data: head ? null : hit, error: null, ...(countMode ? { count: matched().length } : {}) }
    }
    const b: any = {
      select(_cols?: string, o?: { count?: string; head?: boolean }) { if (o?.count) countMode = true; if (o?.head) head = true; return b },
      eq(f: string, v: unknown) { filters.push((r) => r[f] === v); return b },
      neq(f: string, v: unknown) { filters.push((r) => r[f] !== v); return b },
      in(f: string, vs: unknown[]) { filters.push((r) => vs.includes(r[f])); return b },
      gt(f: string, v: string) { filters.push((r) => String(r[f]) > v); return b },
      lt(f: string, v: string) { filters.push((r) => String(r[f]) < v); return b },
      is(f: string, v: unknown) { filters.push((r) => (v === null ? r[f] == null : r[f] === v)); return b },
      not(f: string, op: string, v: unknown) { if (op === 'is') filters.push((r) => (v === null ? r[f] != null : r[f] !== v)); return b },
      order() { return b }, or() { return b }, limit(n: number) { limitN = n; return b },
      update(p: Row) { patch = p; return b }, delete() { del = true; return b }, insert(r: Row) { insertRow = { ...r }; return b },
      maybeSingle() { const r = run(); return Promise.resolve({ ...r, data: Array.isArray(r.data) ? (r.data[0] ?? null) : r.data }) },
      single() { return b.maybeSingle() },
      then(resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) { return Promise.resolve(run()).then(resolve, reject) },
    }
    return b
  }
  return from
}

let server: ReturnType<typeof Bun.serve>
let sign: (userId: string) => Promise<string>
const savedUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
const original = (supabaseAdmin as any).from

beforeAll(async () => {
  const { publicKey, privateKey } = await generateKeyPair('RS256')
  const jwk = { ...(await exportJWK(publicKey)), kid: 'test-key', alg: 'RS256', use: 'sig' }
  server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => Response.json({ keys: [jwk] }) })
  const base = `http://127.0.0.1:${server.port}`
  process.env.NEXT_PUBLIC_SUPABASE_URL = base
  sign = (userId) => new SignJWT({ email: `${userId}@example.com` }).setProtectedHeader({ alg: 'RS256', kid: 'test-key' })
    .setSubject(userId).setIssuer(`${base}/auth/v1`).setAudience('authenticated').setIssuedAt().setExpirationTime('10m').sign(privateKey)
})
afterAll(() => {
  ;(supabaseAdmin as any).from = original
  server?.stop(true)
  if (savedUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL; else process.env.NEXT_PUBLIC_SUPABASE_URL = savedUrl
})


const world = (role: string, authType = 'oauth') => {
  const tables: Record<string, Row[]> = {
    profiles: [{ id: 'u1', org_id: 'org-a', email: 'u1@example.com' }],
    organization_members: [{ id: 'm-u1', org_id: 'org-a', user_id: 'u1', role, status: 'active', email: 'u1@example.com' }],
    mcp_servers: [{ id: 'mcp-1', org_id: 'org-a', name: 'S', status: 'active', server_url: 'https://mcp.example.com/mcp', auth_type: authType }],
    mcp_oauth_connections: [{ server_id: 'mcp-1', org_id: 'org-a', status: 'connected', issuer: 'https://auth.example.com', connected_at: '2026-01-01T00:00:00Z', connected_by: 'u1',
      encrypted_tokens: 'SECRET-TOKENS', encrypted_client_secret: 'SECRET-CLIENT', client_id: 'cid', token_endpoint: 'https://auth.example.com/t' }],
    mcp_oauth_sessions: [{ state_hash: 'h'.repeat(64), server_id: 'mcp-1', org_id: 'org-a', encrypted_verifier: 'SECRET-VERIFIER' }],
    audit_logs: [], api_tokens: [],
  }
  ;(supabaseAdmin as any).from = makeDb(tables)
  return tables
}
const call = async (handler: any, userId: string, method: string, body?: unknown) => {
  const req = new NextRequest('https://app.test/api/v1/mcp-servers/mcp-1/oauth', { method, headers: { authorization: `Bearer ${await sign(userId)}`, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) })
  const res: Response = await handler(req, { params: Promise.resolve({ id: 'mcp-1' }) })
  return { status: res.status, text: await res.text() }
}
const route = async () => await import('@/app/api/v1/mcp-servers/[id]/oauth/route')

describe('MCP OAuth connection route', () => {
  test('any member can see the status, and no token or secret is ever returned', async () => {
    world('member')
    const r = await call((await route()).GET, 'u1', 'GET')
    expect(r.status).toBe(200)
    const body = JSON.parse(r.text)
    expect(body.data.connected).toBe(true); expect(body.data.issuerHost).toBe('auth.example.com')
    expect(r.text).not.toContain('SECRET'); expect(r.text).not.toContain('cid')
  })
  test('a plain member cannot connect or disconnect', async () => {
    const t = world('member')
    expect((await call((await route()).POST, 'u1', 'POST', {})).status).toBe(403)
    expect((await call((await route()).DELETE, 'u1', 'DELETE')).status).toBe(403)
    expect(t.mcp_oauth_connections).toHaveLength(1)
  })
  test('an admin can disconnect, which removes the tokens and pending sign-ins', async () => {
    const t = world('admin')
    expect((await call((await route()).DELETE, 'u1', 'DELETE')).status).toBe(200)
    expect(t.mcp_oauth_connections).toHaveLength(0); expect(t.mcp_oauth_sessions).toHaveLength(0)
  })
  test('connecting a server that is not set to OAuth is refused before any network call', async () => {
    const saved = process.env.NEXT_PUBLIC_APP_URL; process.env.NEXT_PUBLIC_APP_URL = 'https://app.test'
    try { world('admin', 'none'); expect((await call((await route()).POST, 'u1', 'POST', {})).status).toBe(409) }
    finally { if (saved === undefined) delete process.env.NEXT_PUBLIC_APP_URL; else process.env.NEXT_PUBLIC_APP_URL = saved }
  })
  test('a client secret without a client ID is a validation error', async () => {
    world('admin')
    expect((await call((await route()).POST, 'u1', 'POST', { clientSecret: 'x' })).status).toBe(400)
  })
})

describe('MCP OAuth callback', () => {
  const cb = async (query: string, cookie?: string) => {
    const { GET } = await import('@/app/api/v1/mcp-oauth/callback/route')
    const res = await GET(new NextRequest(`https://app.test/api/v1/mcp-oauth/callback?${query}`, cookie ? { headers: { cookie: `fp_mcp_oauth_state=${cookie}` } } : {}))
    return { status: res.status, location: res.headers.get('location') ?? '' }
  }
  test('without the matching cookie the sign-in is refused and the pending session is NOT consumed', async () => {
    const t = world('admin')
    const state = 's'.repeat(43)
    t.mcp_oauth_sessions.push({ state_hash: hashState(state), server_id: 'mcp-1', org_id: 'org-a', user_id: 'u1', encrypted_verifier: 'v', expires_at: new Date(Date.now() + 600e3).toISOString() })
    for (const cookie of [undefined, 'other-browser']) {
      const r = await cb(`code=abc&state=${state}`, cookie)
      expect(r.status).toBe(307); expect(r.location).toContain('mcp_oauth=error'); expect(r.location).not.toContain('success')
    }
    expect(t.mcp_oauth_sessions).toHaveLength(2)
  })
  test('with the cookie but an unknown state, the result is a safe error and no tokens are stored', async () => {
    const t = world('admin'); t.mcp_oauth_connections.length = 0
    const state = 's'.repeat(43)
    const r = await cb(`code=abc&state=${state}`, state)
    expect(r.location).toContain('mcp_oauth=error'); expect(t.mcp_oauth_connections).toHaveLength(0)
  })
  test('in production with NEXT_PUBLIC_APP_URL unset, the redirect fails closed (no Host-derived base)', async () => {
    // AUDIT fix (M-3): the redirect base must never come from the request URL's
    // origin (Host header) in production — a misconfigured deployment would
    // otherwise bounce the post-OAuth redirect to an attacker-chosen origin.
    const savedUrl = process.env.NEXT_PUBLIC_APP_URL
    const env = process.env as { NODE_ENV?: string }
    const savedNodeEnv = env.NODE_ENV
    delete process.env.NEXT_PUBLIC_APP_URL
    env.NODE_ENV = 'production'
    try {
      const r = await cb('code=abc&state=x')
      expect(r.status).toBe(500)
      expect(r.location).toBe('')
    } finally {
      env.NODE_ENV = savedNodeEnv
      if (savedUrl === undefined) delete process.env.NEXT_PUBLIC_APP_URL
      else process.env.NEXT_PUBLIC_APP_URL = savedUrl
    }
  })
})
