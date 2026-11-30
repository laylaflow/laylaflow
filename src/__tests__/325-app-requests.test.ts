import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { NextRequest } from 'next/server'
import { supabaseAdmin } from '@/lib/db'
import { createFakeDb, startSessionAuth, type Tables } from './session-route-fixture'
import * as ROUTE from '@/app/api/v1/app-requests/route'

const original = { from: (supabaseAdmin as any).from, rpc: (supabaseAdmin as any).rpc }
const tables: Tables = {}
const auth = { current: null as Awaited<ReturnType<typeof startSessionAuth>> | null }

beforeAll(async () => {
  auth.current = await startSessionAuth()
  const fake = createFakeDb(tables)
  ;(supabaseAdmin as any).rpc = fake.rpc
  ;(supabaseAdmin as any).from = fake.from
})
afterAll(() => {
  auth.current?.stop()
  ;(supabaseAdmin as any).from = original.from
  ;(supabaseAdmin as any).rpc = original.rpc
})
beforeEach(() => {
  for (const key of Object.keys(tables)) delete tables[key]
  Object.assign(tables, { profiles: [], organization_members: [], app_requests: [] })
})

let counter = 0
async function signIn() {
  const userId = `app-req-user-${++counter}`
  tables.profiles.push({ id: userId, org_id: 'org-req', email: `${userId}@example.com` })
  tables.organization_members.push({ id: `m-${counter}`, org_id: 'org-req', user_id: userId, email: `${userId}@example.com`, role: 'member', status: 'active' })
  return { token: await auth.current!.mint(userId), userId }
}
function post(token: string, body: unknown) {
  return ROUTE.POST(new NextRequest('http://localhost/api/v1/app-requests', {
    method: 'POST', body: JSON.stringify(body), headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
  }), { params: Promise.resolve({}) } as never) as Promise<Response>
}

describe('app requests', () => {
  test('a member can request an app and it is stored with their org and user', async () => {
    const { token, userId } = await signIn()
    const response = await post(token, { query: '  Zoho   Books ', note: 'create invoices' })
    expect(response.status).toBe(200)
    expect(tables.app_requests).toHaveLength(1)
    expect(tables.app_requests[0]).toMatchObject({ org_id: 'org-req', user_id: userId, query: 'Zoho Books', note: 'create invoices' })
  })
  test('an empty or oversized request is rejected', async () => {
    const { token } = await signIn()
    expect((await post(token, { query: '   ' })).status).toBe(400)
    expect((await post(token, { query: 'x'.repeat(121) })).status).toBe(400)
    expect((await post(token, { query: 'ok', note: 'n'.repeat(1001) })).status).toBe(400)
    expect(tables.app_requests).toHaveLength(0)
  })
  test('the daily cap stops flooding', async () => {
    const { token } = await signIn()
    for (let i = 0; i < ROUTE.APP_REQUESTS_PER_USER_PER_DAY; i++) expect((await post(token, { query: `app ${i}` })).status).toBe(200)
    expect((await post(token, { query: 'one too many' })).status).toBe(429)
  })
  test('no session means no request', async () => {
    const response = await ROUTE.POST(new NextRequest('http://localhost/api/v1/app-requests', { method: 'POST', body: '{}' }), { params: Promise.resolve({}) } as never) as Response
    expect([401, 403]).toContain(response.status)
  })
})

describe('picker dead end', () => {
  test('an empty search shows the fallback with an HTTP step and a request form', () => {
    const picker = readFileSync('src/components/canvas/node-picker.tsx', 'utf8')
    expect(picker).toContain('<MissingStepHelp')
    expect(picker).toContain("add('http_request')")
    const help = readFileSync('src/components/canvas/missing-step-help.tsx', 'utf8')
    expect(help).toContain('/api/v1/app-requests')
  })
})
