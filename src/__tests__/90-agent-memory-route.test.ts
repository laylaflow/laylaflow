import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { NextRequest } from 'next/server'
import { supabaseAdmin } from '@/lib/db'
import { createFakeDb, startSessionAuth, type Tables } from './session-route-fixture'
import { createMemoryTableFake } from './memory-db-fake'

// Drives the REAL memory route handlers: real JWT verification, real org
// membership lookup, real authorization rules. Only the database is in memory.

const tables: Tables = {}
let failMemory = false
const fake = createFakeDb(tables)
const memoryFake = createMemoryTableFake(tables, { fail: () => failMemory })
let auth: Awaited<ReturnType<typeof startSessionAuth>>
const original = { from: (supabaseAdmin as any).from }
type H = (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>
let LIST: { GET: H; POST: H }
let ITEM: { PATCH: H; DELETE: H }

beforeAll(async () => {
  auth = await startSessionAuth()
  ;(supabaseAdmin as any).from = (table: string) => (table === 'agent_memories' ? memoryFake.from() : fake.from(table))
  LIST = (await import('@/app/api/v1/ai/memory/route')) as unknown as typeof LIST
  ITEM = (await import('@/app/api/v1/ai/memory/[id]/route')) as unknown as typeof ITEM
})
afterAll(() => { auth.stop(); (supabaseAdmin as any).from = original.from })

let counter = 0
beforeEach(() => {
  for (const key of Object.keys(tables)) delete tables[key]
  Object.assign(tables, { profiles: [], organization_members: [], projects: [{ id: 'proj-a', org_id: 'org-a' }, { id: 'proj-b', org_id: 'org-b' }], audit_logs: [], api_tokens: [], agent_memories: [] })
  failMemory = false
})

async function signIn(role: 'owner' | 'admin' | 'member', orgId = 'org-a') {
  const userId = `user-${++counter}`
  tables.profiles.push({ id: userId, org_id: orgId, email: `${userId}@example.com` })
  tables.organization_members.push({ org_id: orgId, user_id: userId, status: 'active', role, email: `${userId}@example.com` })
  return { userId, token: await auth.mint(userId) }
}
const req = (url: string, method: string, token: string | null, body?: unknown) => new NextRequest(url, {
  method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
})
const U = 'https://app.test/api/v1/ai/memory'
const list = (t: string | null) => LIST.GET(req(U, 'GET', t), { params: Promise.resolve({}) })
const create = (t: string | null, body: unknown) => LIST.POST(req(U, 'POST', t, body), { params: Promise.resolve({}) })
const patch = (t: string, id: string, body: unknown) => ITEM.PATCH(req(`${U}/${id}`, 'PATCH', t, body), { params: Promise.resolve({ id }) })
const del = (t: string, id: string) => ITEM.DELETE(req(`${U}/${id}`, 'DELETE', t), { params: Promise.resolve({ id }) })
const data = async (r: Response) => (await r.json()).data

describe('memory routes', () => {
  test('requires sign-in', async () => {
    expect((await list(null)).status).toBe(401)
    expect((await create(null, { scope: { kind: 'org' }, content: 'x' })).status).toBe(401)
  })

  test('members cannot write org memory; admins can; every write is audited without the text', async () => {
    const member = await signIn('member')
    const admin = await signIn('admin')
    expect((await create(member.token, { scope: { kind: 'org' }, content: 'Friday report' })).status).toBe(403)
    const res = await create(admin.token, { scope: { kind: 'org' }, content: 'Friday report goes to finance' })
    expect(res.status).toBe(200)
    const record = (await data(res)).memory
    expect(record).toMatchObject({ status: 'active', source: 'user', orgId: 'org-a' })
    expect(tables.audit_logs.filter(r => r.resource_type === 'agent_memory').map(r => r.action)).toEqual(['memory.created'])
    expect(JSON.stringify(tables.audit_logs)).not.toContain('Friday report')
    expect(tables.agent_memories).toHaveLength(1)
    expect(tables.agent_memories[0]).toMatchObject({ scope_kind: 'org', project_id: null, user_id: null, content: 'Friday report goes to finance' })
  })

  test('the caller cannot choose another user, another org project, or an agent source', async () => {
    const a = await signIn('member')
    expect((await create(a.token, { scope: { kind: 'user', userId: 'someone-else' }, content: 'x' })).status).toBe(400)
    expect((await create(a.token, { scope: { kind: 'project', projectId: 'proj-b' }, content: 'x' })).status).toBe(403)
    expect((await create(a.token, { scope: { kind: 'org' }, content: 'x', source: 'agent' })).status).toBe(400)
    const own = await create(a.token, { scope: { kind: 'user' }, content: 'my note' })
    expect(own.status).toBe(200)
    expect(tables.agent_memories[0].user_id).toBe(a.userId)
  })

  test('another user and another organization never see or touch a private memory', async () => {
    const a = await signIn('member')
    const b = await signIn('member')
    const outsider = await signIn('owner', 'org-b')
    const created = (await data(await create(a.token, { scope: { kind: 'user' }, content: 'private diary' }))).memory
    expect(JSON.stringify(await data(await list(b.token)))).not.toContain('private diary')
    expect(JSON.stringify(await data(await list(outsider.token)))).not.toContain('private diary')
    expect((await del(b.token, created.id)).status).toBe(404)
    expect((await del(outsider.token, created.id)).status).toBe(404)
    expect((await patch(outsider.token, created.id, { action: 'correct', content: 'hacked' })).status).toBe(404)
    expect(tables.agent_memories[0].content).toBe('private diary')
    // Defence in depth: every query the store ran was already filtered to the caller's organization.
    expect(memoryFake.queries.length).toBeGreaterThan(0)
    expect(memoryFake.queries.every(query => query.filters.some(([key]) => key === 'org_id'))).toBe(true)
  })

  test('approve moves a pending record to active; the API rejects approving something not pending', async () => {
    const a = await signIn('member')
    tables.agent_memories.push({ id: 'mem-pending', org_id: 'org-a', scope_kind: 'user', project_id: null, user_id: a.userId, kind: 'fact', content: 'agent guess', source: 'agent', created_by: a.userId, source_run_id: 'run-1', status: 'pending', created_at: new Date().toISOString(), expires_at: new Date(Date.now() + 86_400_000).toISOString(), approved_by: null, approved_at: null, supersedes_id: null, superseded_by_id: null, deleted_at: null, deleted_by: null })
    const ok1 = await patch(a.token, 'mem-pending', { action: 'approve' })
    expect(ok1.status).toBe(200)
    expect(tables.agent_memories[0]).toMatchObject({ status: 'active', approved_by: a.userId })
    expect((await patch(a.token, 'mem-pending', { action: 'approve' })).status).toBe(400)
  })

  test('correct keeps history and delete erases text of the whole chain', async () => {
    const a = await signIn('member')
    const first = (await data(await create(a.token, { scope: { kind: 'user' }, content: 'owner is Bob' }))).memory
    const second = (await data(await patch(a.token, first.id, { action: 'correct', content: 'owner is Ada' }))).memory
    expect(tables.agent_memories.find(r => r.id === first.id)).toMatchObject({ status: 'superseded', superseded_by_id: second.id })
    const del1 = await del(a.token, second.id)
    expect((await data(del1)).erased).toBe(2)
    expect(JSON.stringify(tables.agent_memories)).not.toMatch(/Bob|Ada/)
  })

  test('validation: unknown fields, bad ids, secrets and oversized bodies are refused', async () => {
    const a = await signIn('member')
    expect((await create(a.token, { scope: { kind: 'user' }, content: 'x', extra: 1 })).status).toBe(400)
    expect((await create(a.token, { scope: { kind: 'user' }, content: 'token sk-abcdefghijklmnopqrstuvwxyz123456' })).status).toBe(400)
    expect((await patch(a.token, 'x', { action: 'nope' })).status).toBe(400)
    expect((await del(a.token, '../etc')).status).toBe(404)
    const big = await LIST.POST(new NextRequest(U, { method: 'POST', headers: { authorization: `Bearer ${a.token}`, 'content-type': 'application/json' }, body: JSON.stringify({ scope: { kind: 'user' }, content: 'x'.repeat(40_000) }) }), { params: Promise.resolve({}) })
    expect(big.status).toBe(400)
    expect(tables.agent_memories).toHaveLength(0)
  })

  test('a database failure is a 500 that leaks nothing', async () => {
    const a = await signIn('member')
    failMemory = true
    const res = await list(a.token)
    expect(res.status).toBe(500)
    expect(JSON.stringify(await res.json())).not.toContain('database unavailable')
  })
})
