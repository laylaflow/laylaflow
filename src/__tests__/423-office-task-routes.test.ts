import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { NextRequest } from 'next/server'
import { supabaseAdmin } from '@/lib/db'
import { createFakeDb, startSessionAuth, type Tables } from './session-route-fixture'
import * as LIST from '@/app/api/v1/virtual-office/tasks/route'
import * as ONE from '@/app/api/v1/virtual-office/tasks/[taskId]/route'

const original = { from: (supabaseAdmin as any).from, rpc: (supabaseAdmin as any).rpc }
const tables: Tables = {}
const auth = { current: null as Awaited<ReturnType<typeof startSessionAuth>> | null }
beforeAll(async () => { auth.current = await startSessionAuth(); const fake = createFakeDb(tables); (supabaseAdmin as any).from = fake.from; (supabaseAdmin as any).rpc = fake.rpc })
afterAll(() => { auth.current?.stop(); (supabaseAdmin as any).from = original.from; (supabaseAdmin as any).rpc = original.rpc })

let n = 0
async function signIn(orgId: string, role: string) {
  const userId = `task-user-${++n}`
  tables.profiles.push({ id: userId, org_id: orgId, email: `${userId}@example.com` })
  tables.organization_members.push({ id: `tm-${n}`, org_id: orgId, user_id: userId, email: `${userId}@example.com`, role, status: 'active' })
  return auth.current!.mint(userId)
}
beforeEach(() => {
  for (const k of Object.keys(tables)) delete tables[k]
  Object.assign(tables, { profiles: [], organization_members: [], virtual_office_tasks: [], virtual_office_task_events: [], virtual_office_runs: [], virtual_office_agents: [{ id: 'ag-1', org_id: 'org-a', name: 'Ada', status: 'ACTIVE' }] })
})
const req = (token: string, method: string, body?: unknown) => new NextRequest('http://localhost/api/v1/virtual-office/tasks', { method, ...(body ? { body: JSON.stringify(body) } : {}), headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' } })
const ctx = (taskId: string) => ({ params: Promise.resolve({ taskId }) }) as never

describe('office task routes', () => {
  test('a member creates and works a task; a viewer can read but not change', async () => {
    const member = await signIn('org-a', 'member'); const viewer = await signIn('org-a', 'viewer')
    const created = await LIST.POST(req(member, 'POST', { title: 'Call back client', assigneeAgentId: 'ag-1' }), ctx('') ) as Response
    expect(created.status).toBe(200)
    const id = (await created.json()).data.task.id as string
    expect((await LIST.POST(req(viewer, 'POST', { title: 'x' }), ctx('')) as Response).status).toBe(403)
    expect((await ONE.PATCH(req(viewer, 'PATCH', { action: 'start' }), ctx(id)) as Response).status).toBe(403)
    const started = await ONE.PATCH(req(member, 'PATCH', { action: 'start' }), ctx(id)) as Response
    expect((await started.json()).data.task.status).toBe('in_progress')
    const listed = await (await LIST.GET(req(viewer, 'GET'), ctx('')) as Response).json()
    expect(listed.data.tasks).toHaveLength(1)
    expect(listed.data.counts.active).toBe(1)
  })
  test('bad input is a 400, an illegal move a 409, an unknown task a 404 and another org sees nothing', async () => {
    const member = await signIn('org-a', 'member'); const other = await signIn('org-b', 'admin')
    expect((await LIST.POST(req(member, 'POST', { title: '   ' }), ctx('')) as Response).status).toBe(400)
    const id = (await (await LIST.POST(req(member, 'POST', { title: 'T', assigneeAgentId: 'ag-1' }), ctx('')) as Response).json()).data.task.id as string
    expect((await ONE.PATCH(req(member, 'PATCH', { action: 'complete', resultSummary: 'x' }), ctx(id)) as Response).status).toBe(409)
    expect((await ONE.PATCH(req(member, 'PATCH', { action: 'bogus' }), ctx(id)) as Response).status).toBe(400)
    expect((await ONE.GET(req(member, 'GET'), ctx('missing')) as Response).status).toBe(404)
    expect((await ONE.GET(req(other, 'GET'), ctx(id)) as Response).status).toBe(404)
    expect((await (await LIST.GET(req(other, 'GET'), ctx('')) as Response).json()).data.tasks).toEqual([])
  })
})
