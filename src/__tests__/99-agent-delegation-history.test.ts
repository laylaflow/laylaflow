import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { NextRequest } from 'next/server'
import { supabaseAdmin } from '@/lib/db'
import { buildDelegationHistory, rootRunId, type DelegationRow } from '@/services/agent-delegation-history'
import { createFakeDb, startSessionAuth, type Row, type Tables } from './session-route-fixture'

const tables: Tables = {}
let failTable: string | null = null
const fake = createFakeDb(tables, { failure: table => (table === failTable ? { message: 'database unavailable' } : null) })
let auth: Awaited<ReturnType<typeof startSessionAuth>>
const original = { from: (supabaseAdmin as any).from }
let GET: (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>

beforeAll(async () => {
  auth = await startSessionAuth()
  ;(supabaseAdmin as any).from = fake.from
  GET = (await import('@/app/api/v1/ai/delegation-runs/route')).GET as unknown as typeof GET
})
afterAll(() => { auth.stop(); (supabaseAdmin as any).from = original.from })

let counter = 0
beforeEach(() => {
  for (const key of Object.keys(tables)) delete tables[key]
  Object.assign(tables, { profiles: [], organization_members: [], audit_logs: [], api_tokens: [], agent_runs: [], agent_delegation_runs: [] })
  failTable = null
})
async function signIn(role: 'owner' | 'admin' | 'member', orgId = 'org-a') {
  const userId = `user-${++counter}`
  tables.profiles.push({ id: userId, org_id: orgId, email: `${userId}@example.com` })
  tables.organization_members.push({ org_id: orgId, user_id: userId, status: 'active', role, email: `${userId}@example.com` })
  return { userId, token: await auth.mint(userId) }
}
const del = (child: string, parent: string, depth: number, over: Row = {}, org = 'org-a') =>
  tables.agent_delegation_runs.push({ child_run_id: child, org_id: org, parent_run_id: parent, depth, tool_names: ['read_x'], status: 'completed', error_code: null, total_tokens: 10, tool_calls: 1, started_at: `2026-11-0${depth}T10:00:00Z`, finished_at: '2026-11-08T10:00:01Z', ...over })
const run = (id: string, userId: string, org = 'org-a') => tables.agent_runs.push({ id, org_id: org, user_id: userId })
const list = async (token: string) => { const r = await GET(new NextRequest('https://app.test/api/v1/ai/delegation-runs', { headers: { authorization: `Bearer ${token}` } }), { params: Promise.resolve({}) }); return { status: r.status, body: await r.json() } }

describe('delegation history rules', () => {
  const rows = (items: Array<[string, string]>): DelegationRow[] => items.map(([c, p], i) => ({ child_run_id: c, parent_run_id: p, depth: 1, tool_names: [], status: 'completed', error_code: null, total_tokens: null, tool_calls: null, started_at: `2026-11-0${i + 1}T00:00:00Z`, finished_at: '2026-11-09T00:00:00Z' }))
  test('a depth-2 child resolves to the run a person started', () => {
    const r = rows([['c1', 'run-1'], ['c2', 'c1']])
    expect(rootRunId(r[1], new Map(r.map(x => [x.child_run_id, x])))).toBe('run-1')
  })
  test('members only see delegations under their own runs; an unresolved root is hidden from them', () => {
    const r = rows([['c1', 'run-mine'], ['c2', 'c1'], ['c3', 'run-other'], ['c4', 'run-unknown']])
    const owners = new Map([['run-mine', 'me'], ['run-other', 'them']])
    expect(buildDelegationHistory(r, owners, { userId: 'me', isAdmin: false }).map(e => e.childRunId).sort()).toEqual(['c1', 'c2'])
    expect(buildDelegationHistory(r, owners, { userId: 'me', isAdmin: true })).toHaveLength(4)
  })
  test('unknown statuses are shown as failed, never as success', () => {
    const r = rows([['c1', 'run-1']]); r[0].status = 'weird'
    expect(buildDelegationHistory(r, new Map([['run-1', 'me']]), { userId: 'me', isAdmin: false })[0].status).toBe('failed')
  })
})

describe('delegation history route', () => {
  test('an admin sees the whole organization, newest first, and never another organization', async () => {
    const admin = await signIn('admin')
    const other = await signIn('member')
    run('run-1', other.userId)
    del('c1', 'run-1', 1); del('c2', 'c1', 2); del('x1', 'run-x', 1, {}, 'org-b')
    const { status, body } = await list(admin.token)
    expect(status).toBe(200)
    expect(body.data.delegations.map((d: Row) => d.childRunId)).toEqual(['c2', 'c1'])
    expect(body.data.delegations[0]).toMatchObject({ depth: 2, rootRunId: 'run-1', startedByMe: false })
  })
  test('a member sees only delegations under their own runs and no one else\'s', async () => {
    const me = await signIn('member')
    const other = await signIn('member')
    run('run-mine', me.userId); run('run-theirs', other.userId)
    del('c1', 'run-mine', 1); del('c2', 'run-theirs', 1)
    const { body } = await list(me.token)
    expect(body.data.delegations.map((d: Row) => d.childRunId)).toEqual(['c1'])
    expect(body.data.delegations[0].startedByMe).toBe(true)
  })
  test('responses carry metadata only', async () => {
    const admin = await signIn('owner')
    run('run-1', admin.userId); del('c1', 'run-1', 1)
    const { body } = await list(admin.token)
    expect(Object.keys(body.data.delegations[0]).sort()).toEqual(['childRunId', 'depth', 'errorCode', 'finishedAt', 'parentRunId', 'rootRunId', 'startedAt', 'startedByMe', 'status', 'toolCalls', 'toolNames', 'totalTokens', 'trace'])
  })
  test('a database failure is a 500 with no data', async () => {
    const admin = await signIn('admin')
    failTable = 'agent_delegation_runs'
    const { status, body } = await list(admin.token)
    expect(status).toBe(500)
    expect(body.data).toBeUndefined()
  })
  test('unauthenticated requests are refused', async () => {
    const r = await GET(new NextRequest('https://app.test/api/v1/ai/delegation-runs'), { params: Promise.resolve({}) })
    expect(r.status).toBe(401)
  })
})
