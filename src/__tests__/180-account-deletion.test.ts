import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { NextRequest } from 'next/server'
import { supabaseAdmin } from '@/lib/db'
import { createFakeDb, startSessionAuth, type Tables } from './session-route-fixture'

const tables: Tables = {}
const fake = createFakeDb(tables)
let auth: Awaited<ReturnType<typeof startSessionAuth>>
const admin = (supabaseAdmin.auth as unknown as { admin: Record<string, unknown> }).admin
const original = { from: (supabaseAdmin as any).from, deleteUser: admin.deleteUser }
let deletedAuthUsers: string[] = []
type H = (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>
let ROUTE: { GET: H; POST: H }

beforeAll(async () => {
  auth = await startSessionAuth()
  ;(supabaseAdmin as any).from = fake.from
  admin.deleteUser = async (id: string) => { deletedAuthUsers.push(id); return { error: null } }
  ROUTE = (await import('@/app/api/v1/profile/erase/route')) as unknown as typeof ROUTE
})
afterAll(() => { auth.stop(); (supabaseAdmin as any).from = original.from; admin.deleteUser = original.deleteUser })

beforeEach(() => {
  for (const key of Object.keys(tables)) delete tables[key]
  Object.assign(tables, { profiles: [], organization_members: [], organizations: [], audit_logs: [], api_tokens: [], gdpr_erasure_log: [] })
  deletedAuthUsers = []
})

const addMember = (orgId: string, userId: string, role: string) => {
  tables.profiles.push({ id: userId, org_id: orgId, email: `${userId}@example.com` })
  tables.organization_members.push({ org_id: orgId, user_id: userId, status: 'active', role, email: `${userId}@example.com` })
}
const addOrg = (id: string, extra: Record<string, unknown> = {}) => tables.organizations.push({ id, name: `Org ${id}`, plan: 'free', subscription_status: null, ...extra })
const call = async (handler: H, method: string, userId: string, body?: unknown) => handler(new NextRequest('https://app.test/api/v1/profile/erase', {
  method, headers: { 'content-type': 'application/json', authorization: `Bearer ${await auth.mint(userId)}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
}), { params: Promise.resolve({}) })

describe('account deletion', () => {
  test('a sole member is offered their organisation, and the sign-in account is deleted', async () => {
    addOrg('o1'); addMember('o1', 'u1', 'owner')
    const check = await (await call(ROUTE.GET, 'GET', 'u1')).json()
    expect(check.data).toEqual({ ok: true, soleOrgs: [{ id: 'o1', name: 'Org o1' }] })
    const res = await call(ROUTE.POST, 'POST', 'u1', { confirm: 'DELETE' })
    expect(res.status).toBe(200)
    expect(deletedAuthUsers).toEqual(['u1'])
    expect(tables.organizations).toHaveLength(1) // kept, because the person did not choose to delete it
  })

  test('choosing to delete the organisation removes it', async () => {
    addOrg('o1'); addOrg('o2'); addMember('o1', 'u1', 'owner')
    expect((await call(ROUTE.POST, 'POST', 'u1', { confirm: 'DELETE', deleteOrganization: true })).status).toBe(200)
    expect(tables.organizations.map(o => o.id)).toEqual(['o2'])
    expect(deletedAuthUsers).toEqual(['u1'])
  })

  test('the only owner of an organisation with other members is blocked and nothing is deleted', async () => {
    addOrg('o1'); addMember('o1', 'u1', 'owner'); addMember('o1', 'u2', 'member')
    const res = await call(ROUTE.POST, 'POST', 'u1', { confirm: 'DELETE' })
    expect(res.status).toBe(409)
    expect((await res.json()).error).toContain('only owner')
    expect(deletedAuthUsers).toEqual([])
    expect(tables.profiles).toHaveLength(2)
  })

  test('another owner means the first one can leave', async () => {
    addOrg('o1'); addMember('o1', 'u1', 'owner'); addMember('o1', 'u2', 'owner')
    expect((await call(ROUTE.POST, 'POST', 'u1', { confirm: 'DELETE' })).status).toBe(200)
    expect(deletedAuthUsers).toEqual(['u1'])
  })

  test('a sole member of an organisation with an active paid plan is blocked', async () => {
    addOrg('o1', { plan: 'pro', subscription_status: 'active' }); addMember('o1', 'u1', 'owner')
    const res = await call(ROUTE.POST, 'POST', 'u1', { confirm: 'DELETE', deleteOrganization: true })
    expect(res.status).toBe(409)
    expect((await res.json()).error).toContain('Cancel the subscription')
    expect(deletedAuthUsers).toEqual([])
    expect(tables.organizations).toHaveLength(1)
  })

  test('without the typed confirmation nothing happens', async () => {
    addOrg('o1'); addMember('o1', 'u1', 'owner')
    expect((await call(ROUTE.POST, 'POST', 'u1', { confirm: 'yes' })).status).toBe(400)
    expect(deletedAuthUsers).toEqual([])
  })
})
