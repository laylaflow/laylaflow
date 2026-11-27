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



let rpcCalls: Array<Record<string, unknown>> = []
const world = (members: Array<{ user: string; role: string; status?: string }>, approvals: Row[]) => {
  const tables: Record<string, Row[]> = {
    profiles: [{ id: 'u1', org_id: 'org-a', email: 'u1@example.com' }, { id: 'u2', org_id: 'org-a', email: 'u2@example.com' }],
    organization_members: members.map((m, i) => ({ id: `m${i}`, org_id: 'org-a', user_id: m.user, role: m.role, status: m.status ?? 'active', email: `${m.user}@example.com` })),
    human_approvals: approvals, executions: [], projects: [], workflows: [], audit_logs: [], api_tokens: [],
  }
  rpcCalls = []
  ;(supabaseAdmin as any).from = makeDb(tables)
  ;(supabaseAdmin as any).rpc = async (_name: string, args: Record<string, unknown>) => { rpcCalls.push(args); return { data: { error: 'approval_not_pending' }, error: null } }
  return tables
}
const approval = (requestedBy: string | null, status = 'pending'): Row => ({ id: 'apr-1', execution_id: 'e1', node_id: 'n1', org_id: 'org-a', status, requested_by: requestedBy, message: '', request_data: {}, created_at: '2026-01-01T00:00:00Z' })
const patch = async (userId: string, status: 'approved' | 'rejected', responseData: Record<string, unknown> = {}) => {
  const { PATCH } = await import('@/app/api/v1/approvals/[id]/route')
  const req = new NextRequest('https://app.test/api/v1/approvals/apr-1', { method: 'PATCH', headers: { authorization: `Bearer ${await sign(userId)}`, 'content-type': 'application/json' }, body: JSON.stringify({ status, responseData }) })
  const res: Response = await PATCH(req, { params: Promise.resolve({ id: 'apr-1' }) })
  return { status: res.status, body: await res.json() }
}

describe('workflow approvals: different reviewer', () => {
  test('the person who started the run cannot approve it while another owner or admin exists, and the database is never asked', async () => {
    world([{ user: 'u1', role: 'admin' }, { user: 'u2', role: 'owner' }], [approval('u1')])
    const r = await patch('u1', 'approved')
    expect(r.status).toBe(403); expect(r.body.error).toContain('another owner or admin')
    expect(rpcCalls).toHaveLength(0)
  })
  test('they can still reject', async () => {
    world([{ user: 'u1', role: 'admin' }, { user: 'u2', role: 'owner' }], [approval('u1')])
    await patch('u1', 'rejected'); expect(rpcCalls).toHaveLength(1)
  })
  test('a different reviewer can approve', async () => {
    world([{ user: 'u1', role: 'admin' }, { user: 'u2', role: 'owner' }], [approval('u1')])
    await patch('u2', 'approved'); expect(rpcCalls).toHaveLength(1)
  })
  test('runs with no starter (schedule or webhook) are not affected', async () => {
    world([{ user: 'u1', role: 'admin' }, { user: 'u2', role: 'owner' }], [approval(null)])
    await patch('u1', 'approved'); expect(rpcCalls).toHaveLength(1)
  })
  test('the only active owner or admin can approve their own run', async () => {
    world([{ user: 'u1', role: 'admin' }, { user: 'u2', role: 'owner', status: 'removed' }], [approval('u1')])
    await patch('u1', 'approved'); expect(rpcCalls).toHaveLength(1)
  })
  test('social approval rejects captions that exceed the stored platform limit before resume', async () => {
    const social = approval(null)
    social.request_data = { preview_metadata: { editable_fields: { caption: 'draft' }, constraints: { max_chars: 5 } } }
    world([{ user: 'u1', role: 'admin' }], [social])
    const r = await patch('u1', 'approved', { caption: 'caption too long' })
    expect(r.status).toBe(400)
    expect(rpcCalls).toHaveLength(0)
  })
  test('the list tells the screen what the caller started and whether they are the only reviewer', async () => {
    const seed = (t: Record<string, Row[]>) => {
      t.executions.push({ id: 'e1', workflow_id: 'w1', project_id: 'p1', created_at: '2026-01-01T00:00:00Z', triggered_by: 'manual', status: 'waiting', current_node_id: 'n1' })
      t.projects.push({ id: 'p1', name: 'P', org_id: 'org-a' }); t.workflows.push({ id: 'w1', name: 'W', project_id: 'p1' })
    }
    const { GET } = await import('@/app/api/v1/approvals/route')
    const get = async (userId: string) => (await (await GET(new NextRequest('https://app.test/api/v1/approvals?status=pending', { headers: { authorization: `Bearer ${await sign(userId)}` } }), { params: Promise.resolve({}) } as any)).json()).data[0]
    let t = world([{ user: 'u1', role: 'admin' }, { user: 'u2', role: 'owner' }], [approval('u1')]); seed(t)
    expect(await get('u1')).toMatchObject({ requestedByYou: true, soleReviewer: false })
    expect(await get('u2')).toMatchObject({ requestedByYou: false, soleReviewer: false })
    t = world([{ user: 'u1', role: 'admin' }], [approval('u1')]); seed(t)
    expect(await get('u1')).toMatchObject({ requestedByYou: true, soleReviewer: true })
  })
})
