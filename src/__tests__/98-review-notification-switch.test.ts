import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { NextRequest } from 'next/server'
import { exportJWK, generateKeyPair, SignJWT } from 'jose'
import { supabaseAdmin } from '@/lib/db'

type Row = Record<string, any>

// ── A tiny in-memory stand-in for supabaseAdmin.from(): filters, update, insert, counts ──
function makeDb(tables: Record<string, Row[]>, opts: { claimError?: string } = {}) {
  const from = (table: string) => {
    const filters: Array<(row: Row) => boolean> = []
    let patch: Row | null = null
    let del = false
    let insertRow: Row | null = null
    let upsertRow: Row | null = null
    let upsertKeys: string[] = []
    let countMode = false
    let head = false
    let limitN = Infinity
    const rows = () => (tables[table] ??= [])
    const matched = () => rows().filter((row) => filters.every((f) => f(row)))
    const run = () => {
      if (del) { const hit = matched(); tables[table] = rows().filter((r) => !hit.includes(r)); return { data: hit, error: null } }
      if (upsertRow) { const hit = rows().find((r) => upsertKeys.every((k) => r[k] === upsertRow![k])); if (hit) Object.assign(hit, upsertRow); else rows().push({ ...upsertRow }); return { data: null, error: null } }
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
      update(p: Row) { patch = p; return b }, delete() { del = true; return b }, insert(r: Row) { insertRow = { ...r }; return b }, upsert(r: Row, o?: { onConflict?: string }) { upsertRow = { ...r }; upsertKeys = (o?.onConflict ?? 'id').split(','); return b },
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




const world = (members: Array<{ user: string; role: string }>, state: Row[] = []) => {
  const tables: Record<string, Row[]> = {
    profiles: [{ id: 'u1', org_id: 'org-a', email: 'u1@example.com' }, { id: 'u2', org_id: 'org-a', email: 'u2@example.com' }],
    organization_members: members.map((m, i) => ({ id: `m${i}`, org_id: 'org-a', user_id: m.user, role: m.role, status: 'active', email: `${m.user}@example.com` })),
    review_notification_state: state, audit_logs: [], api_tokens: [],
  }
  ;(supabaseAdmin as any).from = makeDb(tables)
  return tables
}
const call = async (method: 'GET' | 'PUT', userId: string, body?: unknown) => {
  const { GET, PUT } = await import('@/app/api/v1/review-notifications/route')
  const req = new NextRequest('https://app.test/api/v1/review-notifications', { method, headers: { authorization: `Bearer ${await sign(userId)}`, 'content-type': 'application/json' }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) })
  const res: Response = await (method === 'GET' ? GET : PUT)(req, { params: Promise.resolve({}) } as any)
  return { status: res.status, body: await res.json() }
}

describe('reviewer email switch', () => {
  test('defaults to on for an owner or admin', async () => {
    world([{ user: 'u1', role: 'admin' }])
    const r = await call('GET', 'u1'); expect(r.status).toBe(200); expect(r.body.data.emailEnabled).toBe(true)
  })
  test('plain members have no switch (they cannot review)', async () => {
    world([{ user: 'u1', role: 'member' }])
    expect((await call('GET', 'u1')).status).toBe(403); expect((await call('PUT', 'u1', { emailEnabled: false })).status).toBe(403)
  })
  test('turning it off is saved for that person and organization, and keeps the last email time', async () => {
    const t = world([{ user: 'u1', role: 'admin' }, { user: 'u2', role: 'owner' }], [{ org_id: 'org-a', user_id: 'u1', email_enabled: true, last_notified_at: '2026-01-01T00:00:00Z' }])
    expect((await call('PUT', 'u1', { emailEnabled: false })).status).toBe(200)
    expect(t.review_notification_state).toHaveLength(1)
    expect(t.review_notification_state[0]).toMatchObject({ user_id: 'u1', email_enabled: false, last_notified_at: '2026-01-01T00:00:00Z' })
    expect((await call('GET', 'u1')).body.data.emailEnabled).toBe(false)
    expect((await call('GET', 'u2')).body.data.emailEnabled).toBe(true)
  })
  test('someone else cannot be switched: the body only carries the flag, and extra fields are refused', async () => {
    world([{ user: 'u1', role: 'admin' }])
    expect((await call('PUT', 'u1', { emailEnabled: false, userId: 'u2' })).status).toBe(400)
    expect((await call('PUT', 'u1', { emailEnabled: 'no' })).status).toBe(400)
  })
  test('the screen is told whether email sending is configured', async () => {
    world([{ user: 'u1', role: 'admin' }])
    const saved = [process.env.RESEND_API_KEY, process.env.NOTIFICATION_FROM_EMAIL, process.env.NEXT_PUBLIC_APP_URL]
    delete process.env.RESEND_API_KEY
    try { expect((await call('GET', 'u1')).body.data.emailConfigured).toBe(false) }
    finally { if (saved[0] !== undefined) process.env.RESEND_API_KEY = saved[0] }
    process.env.RESEND_API_KEY = 'k'; process.env.NOTIFICATION_FROM_EMAIL = 'a@b.com'; process.env.NEXT_PUBLIC_APP_URL = 'https://app.test'
    try { expect((await call('GET', 'u1')).body.data.emailConfigured).toBe(true) }
    finally { for (const [i, k] of ['RESEND_API_KEY', 'NOTIFICATION_FROM_EMAIL', 'NEXT_PUBLIC_APP_URL'].entries()) { if (saved[i] === undefined) delete process.env[k]; else process.env[k] = saved[i]! } }
  })
})
