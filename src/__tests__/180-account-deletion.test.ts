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

  test('erasure keeps the hash-chained audit rows and scrubs only the columns outside the hash', async () => {
    addOrg('o1'); addMember('o1', 'u1', 'owner'); addMember('o1', 'u2', 'owner')
    const hashed = { org_id: 'o1', action: 'workflow.update', resource_type: 'workflow', resource_id: 'w1', created_at: '2026-01-01T00:00:00.000Z' }
    tables.audit_logs.push(
      { id: 'a1', ...hashed, user_id: 'u1', prev_hash: 'GENESIS', entry_hash: 'h1', ip_address: '203.0.113.9', user_agent: 'Mozilla', metadata: { email: 'u1@example.com' } },
      { id: 'a2', ...hashed, user_id: 'u2', prev_hash: 'h1', entry_hash: 'h2', ip_address: '198.51.100.7', user_agent: 'curl', metadata: { note: 'x' } },
    )
    expect((await call(ROUTE.POST, 'POST', 'u1', { confirm: 'DELETE' })).status).toBe(200)

    // Nothing was deleted, so the chain links (prev_hash -> entry_hash) are intact.
    // The request itself adds one generic api_route audit row, so only the two seeded rows are compared.
    expect(tables.audit_logs.filter(r => r.id === 'a1' || r.id === 'a2').map(r => [r.id, r.prev_hash, r.entry_hash])).toEqual([['a1', 'GENESIS', 'h1'], ['a2', 'h1', 'h2']])
    // The hashed columns are untouched, including user_id.
    expect(tables.audit_logs[0]).toMatchObject({ ...hashed, user_id: 'u1' })
    // Personal data outside the hash is gone from the erased user's rows only.
    expect(tables.audit_logs[0]).toMatchObject({ ip_address: null, user_agent: null, metadata: {} })
    expect(tables.audit_logs[1]).toMatchObject({ ip_address: '198.51.100.7', user_agent: 'curl', metadata: { note: 'x' } })
    // And the erasure record says scrubbed, not deleted.
    expect(tables.gdpr_erasure_log[0].deleted_tables).toMatchObject({ audit_logs_scrubbed: 1 })
    expect(tables.gdpr_erasure_log[0].deleted_tables).not.toHaveProperty('audit_logs')
  })

  test('without the typed confirmation nothing happens', async () => {
    addOrg('o1'); addMember('o1', 'u1', 'owner')
    expect((await call(ROUTE.POST, 'POST', 'u1', { confirm: 'yes' })).status).toBe(400)
    expect(deletedAuthUsers).toEqual([])
  })
})
