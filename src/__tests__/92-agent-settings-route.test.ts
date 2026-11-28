import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { NextRequest } from 'next/server'
import { supabaseAdmin } from '@/lib/db'
import { createFakeDb, startSessionAuth, type Tables } from './session-route-fixture'

const tables: Tables = {}
let fail = false
const fake = createFakeDb(tables, { failure: (table) => (fail && table === 'ai_agent_settings' ? { message: 'database unavailable' } : null) })
let auth: Awaited<ReturnType<typeof startSessionAuth>>
const original = { from: (supabaseAdmin as any).from }
type H = (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>
let ROUTE: { GET: H; PUT: H }

beforeAll(async () => {
  auth = await startSessionAuth()
  ;(supabaseAdmin as any).from = fake.from
  ROUTE = (await import('@/app/api/v1/ai/agent-settings/route')) as unknown as typeof ROUTE
})
afterAll(() => { auth.stop(); (supabaseAdmin as any).from = original.from })

let counter = 0
beforeEach(() => {
  for (const key of Object.keys(tables)) delete tables[key]
  Object.assign(tables, { profiles: [], organization_members: [], audit_logs: [], api_tokens: [], ai_agent_settings: [] })
  fail = false
})
async function signIn(role: 'owner' | 'admin' | 'member', orgId = 'org-a') {
  const userId = `user-${++counter}`
  tables.profiles.push({ id: userId, org_id: orgId, email: `${userId}@example.com` })
  tables.organization_members.push({ org_id: orgId, user_id: userId, status: 'active', role, email: `${userId}@example.com` })
  return { userId, token: await auth.mint(userId) }
}
const call = (handler: H, method: string, token: string | null, body?: unknown) => handler(new NextRequest('https://app.test/api/v1/ai/agent-settings', {
  method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
}), { params: Promise.resolve({}) })

describe('/api/v1/ai/agent-settings', () => {
  test('requires sign-in; with no row both features read as off', async () => {
    expect((await call(ROUTE.GET, 'GET', null)).status).toBe(401)
    const { token } = await signIn('member')
    const res = await call(ROUTE.GET, 'GET', token)
    expect((await res.json()).data.settings).toEqual({ memoryEnabled: false, delegationEnabled: false })
  })
  test('only owners and admins can change settings; members can read them', async () => {
    const member = await signIn('member')
    const admin = await signIn('admin')
    expect((await call(ROUTE.PUT, 'PUT', member.token, { memoryEnabled: true, delegationEnabled: false })).status).toBe(403)
    expect(tables.ai_agent_settings).toHaveLength(0)
    expect((await call(ROUTE.PUT, 'PUT', admin.token, { memoryEnabled: true, delegationEnabled: false })).status).toBe(200)
    expect(tables.ai_agent_settings[0]).toMatchObject({ org_id: 'org-a', memory_enabled: true, delegation_enabled: false, updated_by: admin.userId })
    expect((await (await call(ROUTE.GET, 'GET', member.token)).json()).data.settings).toEqual({ memoryEnabled: true, delegationEnabled: false })
  })
  test('settings are per organization', async () => {
    const other = await signIn('owner', 'org-b')
    const mine = await signIn('member')
    await call(ROUTE.PUT, 'PUT', other.token, { memoryEnabled: true, delegationEnabled: true })
    expect((await (await call(ROUTE.GET, 'GET', mine.token)).json()).data.settings).toEqual({ memoryEnabled: false, delegationEnabled: false })
  })
  test('rejects unknown or non-boolean fields and database failures do not leak', async () => {
    const admin = await signIn('admin')
    expect((await call(ROUTE.PUT, 'PUT', admin.token, { memoryEnabled: 'yes', delegationEnabled: false })).status).toBe(400)
    expect((await call(ROUTE.PUT, 'PUT', admin.token, { memoryEnabled: true, delegationEnabled: false, orgId: 'org-b' })).status).toBe(400)
    fail = true
    const res = await call(ROUTE.GET, 'GET', admin.token)
    expect(res.status).toBe(503)
    expect(JSON.stringify(await res.json())).not.toContain('database unavailable')
  })
})
