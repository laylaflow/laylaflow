import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { NextRequest } from 'next/server'
import { exportJWK, generateKeyPair, SignJWT } from 'jose'
import { supabaseAdmin } from '@/lib/db'
import { runApprovalDeps } from '@/services/mcp-run-approval'
import { hashRunRequest } from '@/services/mcp-run-requests'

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
        if (table === 'mcp_run_requests' && patch.status === 'starting' && opts.claimError) return { data: null, error: { message: opts.claimError } }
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





const future = new Date(Date.now() + 3600_000).toISOString()
const past = new Date(Date.now() - 3600_000).toISOString()
const reqRow = (over: Row = {}): Row => {
  const trigger = over.trigger_data ?? { name: 'x', password: 'hunter2' }
  return { id: 'mrr-1', org_id: 'org-a', api_token_id: 'tok-1', workflow_id: 'w-a', project_id: 'p-a', trigger_data: trigger, request_sha256: hashRunRequest('w-a', trigger), idempotency_key: 'k1', status: 'pending', requested_by: 'u1', expires_at: future, created_at: '2026-01-01T00:00:00Z', ...over }
}
let startCalls: Array<Record<string, any>> = []
let startImpl: () => Promise<string> = async () => 'exec-9'
const savedStart = runApprovalDeps.start
const world = (members: Array<{ user: string; role: string }>, requests: Row[] = [reqRow()], opts: { claimError?: string; token?: Row | null } = {}) => {
  const tables: Record<string, Row[]> = {
    profiles: [{ id: 'u1', org_id: 'org-a', email: 'u1@example.com' }, { id: 'u2', org_id: 'org-a', email: 'u2@example.com' }, { id: 'u3', org_id: 'org-a', email: 'u3@example.com' }],
    organization_members: members.map((m, i) => ({ id: `m${i}`, org_id: 'org-a', user_id: m.user, role: m.role, status: 'active', email: `${m.user}@example.com` })),
    mcp_run_requests: requests, audit_logs: [],
    api_tokens: opts.token === null ? [] : [{ id: 'tok-1', org_id: 'org-a', name: 'CI token', revoked_at: null, expires_at: null, mcp_allowed_workflow_ids: ['w-a'], ...(opts.token ?? {}) }],
    workflows: [{ id: 'w-a', name: 'Send report' }],
  }
  ;(supabaseAdmin as any).from = makeDb(tables, { claimError: opts.claimError })
  startCalls = []; startImpl = async () => 'exec-9'
  runApprovalDeps.start = (async (p: any) => { startCalls.push(p); return startImpl() }) as any
  return tables
}
afterAll(() => { runApprovalDeps.start = savedStart })
const decide = async (userId: string, decision: 'approve' | 'reject', id = 'mrr-1') => {
  const { POST } = await import('@/app/api/v1/mcp-run-requests/[id]/route')
  const req = new NextRequest(`https://app.test/api/v1/mcp-run-requests/${id}`, { method: 'POST', headers: { authorization: `Bearer ${await sign(userId)}`, 'content-type': 'application/json' }, body: JSON.stringify({ decision }) })
  const res: Response = await POST(req, { params: Promise.resolve({ id }) } as any)
  return { status: res.status, body: await res.json() }
}
const list = async (userId: string) => {
  const { GET } = await import('@/app/api/v1/mcp-run-requests/route')
  const res: Response = await GET(new NextRequest('https://app.test/api/v1/mcp-run-requests', { headers: { authorization: `Bearer ${await sign(userId)}` } }), { params: Promise.resolve({}) } as any)
  return { status: res.status, body: await res.json() }
}
const two = [{ user: 'u1', role: 'admin' }, { user: 'u2', role: 'owner' }, { user: 'u3', role: 'member' }]

describe('approving a held MCP run', () => {
  test('another admin approves: the run starts once with the namespaced key, and the decision is recorded', async () => {
    const t = world(two)
    const r = await decide('u2', 'approve')
    expect(r.status).toBe(200); expect(r.body.data).toMatchObject({ status: 'started', executionId: 'exec-9' })
    expect(startCalls).toHaveLength(1)
    expect(startCalls[0]).toMatchObject({ workflowId: 'w-a', projectId: 'p-a', triggeredBy: 'api', triggerIdempotencyKey: 'mcp:tok-1:k1', requireActive: true })
    expect(t.mcp_run_requests[0]).toMatchObject({ status: 'started', reviewed_by: 'u2', self_approved: false, execution_id: 'exec-9' })
    expect(t.audit_logs.some((a) => a.action === 'mcp.workflow_run_approved')).toBe(true)
  })
  test('a second approve (double click) cannot start it again', async () => {
    world(two)
    await decide('u2', 'approve')
    const again = await decide('u2', 'approve')
    expect(again.status).toBe(409); expect(startCalls).toHaveLength(1)
  })
  test('the token owner cannot approve while another admin exists, but can reject', async () => {
    const t = world(two)
    const r = await decide('u1', 'approve')
    expect(r.status).toBe(403); expect(startCalls).toHaveLength(0); expect(t.mcp_run_requests[0].status).toBe('pending')
    expect((await decide('u1', 'reject')).status).toBe(200); expect(t.mcp_run_requests[0].status).toBe('rejected')
  })
  test('the sole reviewer may approve their own, recorded as self-approved', async () => {
    const t = world([{ user: 'u1', role: 'owner' }, { user: 'u3', role: 'member' }])
    expect((await decide('u1', 'approve')).status).toBe(200)
    expect(t.mcp_run_requests[0]).toMatchObject({ status: 'started', self_approved: true })
  })
  test('the database rule is a second line of defence when another admin joined after the check', async () => {
    const t = world([{ user: 'u1', role: 'owner' }], [reqRow()], { claimError: 'mcp_reviewer_rule: another owner or admin must approve this request' })
    const r = await decide('u1', 'approve')
    expect(r.status).toBe(403); expect(startCalls).toHaveLength(0); expect(t.mcp_run_requests[0].status).toBe('pending')
  })
  test('plain members cannot decide or list', async () => {
    world(two)
    expect((await decide('u3', 'approve')).status).toBe(403); expect((await list('u3')).status).toBe(403); expect(startCalls).toHaveLength(0)
  })
  test('expired and rejected requests cannot be approved', async () => {
    world(two, [reqRow({ expires_at: past })]); expect((await decide('u2', 'approve')).status).toBe(409); expect(startCalls).toHaveLength(0)
    world(two, [reqRow({ status: 'rejected' })]); expect((await decide('u2', 'approve')).status).toBe(409); expect(startCalls).toHaveLength(0)
  })
  test('a request of another organization looks missing', async () => {
    world(two, [reqRow({ org_id: 'org-b' })]); expect((await decide('u2', 'approve')).status).toBe(404); expect(startCalls).toHaveLength(0)
  })
  test('a tampered stored input fails the integrity check and nothing starts', async () => {
    const t = world(two, [reqRow({ request_sha256: 'f'.repeat(64) })])
    expect((await decide('u2', 'approve')).status).toBe(500); expect(startCalls).toHaveLength(0); expect(t.mcp_run_requests[0].status).toBe('pending')
  })
  test('a revoked, expired or removed token, or a workflow taken off its list, blocks approval but not rejection', async () => {
    for (const token of [{ revoked_at: '2026-01-02T00:00:00Z' }, { expires_at: past }, { mcp_allowed_workflow_ids: [] }, null] as Array<Row | null>) {
      const t = world(two, [reqRow()], { token })
      expect((await decide('u2', 'approve')).status).toBe(409); expect(startCalls).toHaveLength(0); expect(t.mcp_run_requests[0].status).toBe('pending')
    }
    const t = world(two, [reqRow()], { token: { revoked_at: '2026-01-02T00:00:00Z' } })
    expect((await decide('u2', 'reject')).status).toBe(200); expect(t.mcp_run_requests[0].status).toBe('rejected')
  })
  test('if the workflow cannot start, the request is marked failed with a clear message and no internals leak', async () => {
    const t = world(two); startImpl = async () => { throw new Error('connect ECONNREFUSED 10.0.0.5:5432 secret') }
    const r = await decide('u2', 'approve')
    expect(r.status).toBe(200); expect(r.body.data.status).toBe('failed'); expect(JSON.stringify(r.body)).not.toContain('10.0.0.5')
    expect(t.mcp_run_requests[0].status).toBe('failed')
    const t2 = world(two); startImpl = async () => { throw new Error('Workflow is not active') }
    expect((await decide('u2', 'approve')).body.data.error).toContain('not active'); expect(t2.mcp_run_requests[0].status).toBe('failed')
  })
})

describe('listing held MCP runs', () => {
  test('shows workflow, token and a redacted truncated preview, only pending and unexpired', async () => {
    world(two, [reqRow({ trigger_data: { name: 'x', password: 'hunter2', big: 'y'.repeat(2000) } }), reqRow({ id: 'mrr-2', idempotency_key: 'k2', expires_at: past }), reqRow({ id: 'mrr-3', idempotency_key: 'k3', status: 'rejected' })])
    const r = await list('u2')
    expect(r.status).toBe(200); expect(r.body.data.count).toBe(1)
    const item = r.body.data.items[0]
    expect(item).toMatchObject({ id: 'mrr-1', workflowName: 'Send report', tokenName: 'CI token', requestedByYou: false, inputTruncated: true })
    expect(item.inputPreview).not.toContain('hunter2'); expect(item.inputPreview.length).toBeLessThanOrEqual(802)
  })
  test('flags your own token and whether you are the only reviewer', async () => {
    world(two); expect((await list('u1')).body.data).toMatchObject({ soleReviewer: false, items: [{ requestedByYou: true }] })
    world([{ user: 'u1', role: 'owner' }]); expect((await list('u1')).body.data.soleReviewer).toBe(true)
  })
})

describe('which executions a token may control', () => {
  const setup = () => {
    const tables: Record<string, Row[]> = {
      // The fake filters on literal keys, so each row carries the joined path verifyOrgAccess filters on.
      executions: [
        { 'workflows.projects.org_id': 'org-a', id: 'e-mine', workflow_id: 'w-a', project_id: 'p-a', status: 'failed', trigger_data: { a: 1 }, trigger_idempotency_key: 'mcp:tok-1:k1' },
        { 'workflows.projects.org_id': 'org-a', id: 'e-other-token', workflow_id: 'w-a', project_id: 'p-a', status: 'failed', trigger_data: {}, trigger_idempotency_key: 'mcp:tok-2:k1' },
        { 'workflows.projects.org_id': 'org-a', id: 'e-manual', workflow_id: 'w-a', project_id: 'p-a', status: 'failed', trigger_data: {}, trigger_idempotency_key: null },
        { 'workflows.projects.org_id': 'org-a', id: 'e-prefix-trick', workflow_id: 'w-a', project_id: 'p-a', status: 'failed', trigger_data: {}, trigger_idempotency_key: 'mcp:tok-10:k1' },
        { 'workflows.projects.org_id': 'org-b', id: 'e-other-org', workflow_id: 'w-x', project_id: 'p-b', status: 'failed', trigger_data: {}, trigger_idempotency_key: 'mcp:tok-1:k9' },
      ],
    }
    ;(supabaseAdmin as any).from = makeDb(tables)
  }
  test('only runs this token started, inside its own organization', async () => {
    setup()
    const { defaultRunControlDeps } = await import('@/services/mcp-run-control-tools')
    const load = (id: string, tok = 'tok-1', org = 'org-a') => defaultRunControlDeps.loadOwnedExecution(id, tok, org)
    expect(await load('e-mine')).toMatchObject({ id: 'e-mine', workflowId: 'w-a', status: 'failed', triggerData: { a: 1 } })
    expect(await load('e-other-token')).toBeNull()
    expect(await load('e-manual')).toBeNull()
    expect(await load('e-prefix-trick')).toBeNull()
    expect(await load('e-other-org')).toBeNull()
    expect(await load('e-mine', 'tok-1', 'org-b')).toBeNull()
    expect(await load('nope')).toBeNull()
  })
})

describe('creating a token with the run gate', () => {
  const create = async (body: Record<string, unknown>) => {
    const tables = world(two, [], {})
    tables.projects = [{ id: 'p-a', org_id: 'org-a' }]
    tables.workflows = [{ id: 'w-a', project_id: 'p-a' }]
    tables.api_tokens = []
    const { POST } = await import('@/app/api/v1/api-tokens/route')
    const req = new NextRequest('https://app.test/api/v1/api-tokens', { method: 'POST', headers: { authorization: `Bearer ${await sign('u1')}`, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'CI token', scopes: ['mcp:access', 'mcp:execute'], mcpWorkflowIds: ['w-a'], ...body }) })
    const res: Response = await POST(req, { params: Promise.resolve({}) } as any)
    return { status: res.status, row: tables.api_tokens[0] }
  }
  test('new tokens that can run workflows need approval by default', async () => {
    const r = await create({}); expect(r.status).toBe(201); expect(r.row.mcp_runs_need_approval).toBe(true)
  })
  test('an admin can turn it off explicitly, and it must be a real boolean', async () => {
    expect((await create({ mcpRunsNeedApproval: false })).row.mcp_runs_need_approval).toBe(false)
    expect((await create({ mcpRunsNeedApproval: 'no' })).status).toBe(400)
  })
  test('the setting makes no sense without the run scope', async () => {
    expect((await create({ scopes: ['mcp:access'], mcpWorkflowIds: [], mcpRunsNeedApproval: false })).status).toBe(400)
  })
})
