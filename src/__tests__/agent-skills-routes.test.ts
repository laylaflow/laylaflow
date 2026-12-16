import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { NextRequest } from 'next/server'
import { supabaseAdmin } from '@/lib/db'
import { createFakeDb, startSessionAuth, type Row, type Tables } from './session-route-fixture'

// Behaviour tests for the reusable agent skill routes. Real route handlers, real signed
// JWTs and real membership checks. Only the database is an in-memory fake, and the
// cap and duplicate-name rules that live in Postgres are simulated through the fake's
// failure hook (their SQL is covered by the disposable database suite).

const tables: Tables = {}
let failure: ((table: string, op: string) => { code?: string; message: string } | null) | undefined
const fake = createFakeDb(tables, { failure: (table, op) => (failure ? failure(table, op) : null) })
const original = { from: (supabaseAdmin as any).from, rpc: (supabaseAdmin as any).rpc }
let auth: Awaited<ReturnType<typeof startSessionAuth>>

type H = (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>
let LIST: { GET: H; POST: H }
let ITEM: { GET: H; PATCH: H; DELETE: H }

const SKILL_A = '00000000-0000-4000-8000-0000000000a1'
const SKILL_UNKNOWN = '00000000-0000-4000-8000-0000000000ff'

beforeAll(async () => {
  auth = await startSessionAuth()
  ;(supabaseAdmin as any).from = fake.from
  ;(supabaseAdmin as any).rpc = fake.rpc
  LIST = (await import('@/app/api/v1/ai/skills/route')) as unknown as { GET: H; POST: H }
  ITEM = (await import('@/app/api/v1/ai/skills/[id]/route')) as unknown as { GET: H; PATCH: H; DELETE: H }
})

afterAll(() => {
  auth.stop()
  ;(supabaseAdmin as any).from = original.from
  ;(supabaseAdmin as any).rpc = original.rpc
})

beforeEach(() => {
  for (const key of Object.keys(tables)) delete tables[key]
  failure = undefined
  Object.assign(tables, {
    profiles: [],
    organization_members: [],
    audit_logs: [],
    api_tokens: [],
    organizations: [
      { id: 'org-a', plan: 'free', subscription_status: null, current_period_end: null, plan_code: null },
      { id: 'org-b', plan: 'free', subscription_status: null, current_period_end: null, plan_code: null },
    ],
    agent_skills: [{
      id: SKILL_A,
      org_id: 'org-a',
      created_by: 'author-a',
      name: 'Refunds',
      description: '',
      instructions: 'Check the order before promising a refund.',
      version: 1,
      created_at: '2026-12-01T00:00:00.000Z',
      updated_at: '2026-12-01T00:00:00.000Z',
    }],
  })
})

let counter = 0
async function signIn(role: 'owner' | 'admin' | 'member' | 'viewer', orgId = 'org-a', userId?: string) {
  const id = userId ?? `user-${++counter}`
  tables.profiles.push({ id, org_id: orgId, email: `${id}@example.com` })
  tables.organization_members.push({ org_id: orgId, user_id: id, status: 'active', role, email: `${id}@example.com` })
  return auth.mint(id)
}

const request = (method: string, url: string, token: string, body?: unknown) =>
  new NextRequest(`https://app.test${url}`, {
    method,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
const listGet = (token: string) => LIST.GET(request('GET', '/api/v1/ai/skills', token), { params: Promise.resolve({}) })
const create = (token: string, body: unknown) => LIST.POST(request('POST', '/api/v1/ai/skills', token, body), { params: Promise.resolve({}) })
const itemCall = (method: 'GET' | 'PATCH' | 'DELETE', token: string, id: string, body?: unknown) =>
  ITEM[method](request(method, `/api/v1/ai/skills/${id}`, token, body), { params: Promise.resolve({ id }) })

const skillRows = () => tables.agent_skills as Row[]

describe('listing skills', () => {
  test('any member of the organization can read its skills, including viewers', async () => {
    const token = await signIn('viewer')
    const response = await listGet(token)
    expect(response.status).toBe(200)
    const body = (await response.json() as { data: Row[] }).data
    expect(body.map(row => row.id)).toEqual([SKILL_A])
  })

  test('another organization sees none of these skills', async () => {
    const token = await signIn('owner', 'org-b')
    const body = (await (await listGet(token)).json() as { data: Row[] }).data
    expect(body).toEqual([])
  })
})

describe('creating skills', () => {
  test('a viewer cannot create a skill', async () => {
    const token = await signIn('viewer')
    const response = await create(token, { name: 'Shipping', instructions: 'Quote the carrier first.' })
    expect(response.status).toBe(403)
    expect(skillRows()).toHaveLength(1)
  })

  test('a member creates a skill owned by their organization and author', async () => {
    const token = await signIn('member')
    const response = await create(token, { name: 'Shipping', description: 'Carrier quotes', instructions: 'Quote the carrier first.' })
    expect(response.status).toBe(201)
    const created = skillRows().find(row => row.name === 'Shipping')
    expect(created).toMatchObject({ org_id: 'org-a', instructions: 'Quote the carrier first.' })
    expect(created?.created_by).toBeTruthy()
  })

  test('unknown fields are rejected, so clients cannot set org or version on create', async () => {
    const token = await signIn('member')
    const response = await create(token, { name: 'Shipping', instructions: 'Quote first.', org_id: 'org-b' })
    expect(response.status).toBe(400)
    expect(skillRows()).toHaveLength(1)
  })

  test('empty instructions are rejected', async () => {
    const token = await signIn('member')
    const response = await create(token, { name: 'Shipping', instructions: '   ' })
    expect(response.status).toBe(400)
  })

  test('a duplicate name in the same organization returns a clear error', async () => {
    failure = (table, op) => (table === 'agent_skills' && op === 'insert' ? { code: '23505', message: 'duplicate key value' } : null)
    const token = await signIn('member')
    const response = await create(token, { name: 'Refunds', instructions: 'Something else.' })
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ error: expect.stringContaining('already exists') })
  })

  test('the organization cap is reported as a 400 and no skill is written', async () => {
    for (let index = 0; index < 49; index++) {
      skillRows().push({ id: `00000000-0000-4000-8000-${String(index + 100).padStart(12, '0')}`, org_id: 'org-a', name: `Filler ${index}`, instructions: 'x', version: 1 })
    }
    expect(skillRows().filter(row => row.org_id === 'org-a')).toHaveLength(50)
    const token = await signIn('member')
    const response = await create(token, { name: 'Over the cap', instructions: 'Nope.' })
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ error: expect.stringContaining('50-skill limit') })
    expect(skillRows().some(row => row.name === 'Over the cap')).toBe(false)
  })

  test('the database cap error from a racing insert is also reported as the limit', async () => {
    failure = (table, op) => (table === 'agent_skills' && op === 'insert'
      ? { code: '23514', message: 'Organization agent skill limit reached' }
      : null)
    const token = await signIn('member')
    const response = await create(token, { name: 'Raced', instructions: 'Late insert.' })
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ error: expect.stringContaining('50-skill limit') })
  })
})

describe('editing skills', () => {
  test('the author can edit their skill, and the version increments', async () => {
    const token = await signIn('member', 'org-a', 'author-a')
    const response = await itemCall('PATCH', token, SKILL_A, { version: 1, instructions: 'Check the order and the date.' })
    expect(response.status).toBe(200)
    expect(skillRows().find(row => row.id === SKILL_A)).toMatchObject({ version: 2, instructions: 'Check the order and the date.' })
  })

  test('another member cannot edit a skill they did not write', async () => {
    const token = await signIn('member')
    const response = await itemCall('PATCH', token, SKILL_A, { version: 1, instructions: 'Hijacked.' })
    expect(response.status).toBe(403)
    expect(skillRows().find(row => row.id === SKILL_A)).toMatchObject({ version: 1, instructions: 'Check the order before promising a refund.' })
  })

  test('an admin can edit any skill in their organization', async () => {
    const token = await signIn('admin')
    const response = await itemCall('PATCH', token, SKILL_A, { version: 1, description: 'Reviewed by admin' })
    expect(response.status).toBe(200)
  })

  test('a stale version is rejected so a concurrent edit is not silently overwritten', async () => {
    const token = await signIn('admin')
    const response = await itemCall('PATCH', token, SKILL_A, { version: 7, instructions: 'Old copy.' })
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ error: expect.stringContaining('changed while you were editing') })
    expect(skillRows().find(row => row.id === SKILL_A)?.instructions).toBe('Check the order before promising a refund.')
  })

  test('a viewer cannot edit, even a skill they did not write', async () => {
    const token = await signIn('viewer', 'org-a', 'author-a')
    const response = await itemCall('PATCH', token, SKILL_A, { version: 1, instructions: 'Viewer edit.' })
    expect(response.status).toBe(403)
  })

  test('a PATCH with no fields is rejected', async () => {
    const token = await signIn('admin')
    const response = await itemCall('PATCH', token, SKILL_A, { version: 1 })
    expect(response.status).toBe(400)
  })
})

describe('deleting skills', () => {
  test('another member cannot delete a skill they did not write', async () => {
    const token = await signIn('member')
    const response = await itemCall('DELETE', token, SKILL_A)
    expect(response.status).toBe(403)
    expect(skillRows().some(row => row.id === SKILL_A)).toBe(true)
  })

  test('an admin can delete a skill, and it is removed', async () => {
    const token = await signIn('admin')
    const response = await itemCall('DELETE', token, SKILL_A)
    expect(response.status).toBe(200)
    expect(skillRows().some(row => row.id === SKILL_A)).toBe(false)
  })

  test('a viewer cannot delete a skill', async () => {
    const token = await signIn('viewer', 'org-a', 'author-a')
    const response = await itemCall('DELETE', token, SKILL_A)
    expect(response.status).toBe(403)
  })
})

describe('organization isolation', () => {
  test('a member of another organization cannot read, edit or delete a skill by its id', async () => {
    const token = await signIn('owner', 'org-b')
    const read = await itemCall('GET', token, SKILL_A)
    const edit = await itemCall('PATCH', token, SKILL_A, { version: 1, instructions: 'Cross-org edit.' })
    const remove = await itemCall('DELETE', token, SKILL_A)
    expect(read.status).toBe(404)
    expect(edit.status).toBe(404)
    expect(remove.status).toBe(404)
    expect(skillRows().find(row => row.id === SKILL_A)).toMatchObject({ version: 1, instructions: 'Check the order before promising a refund.' })
  })

  test('an unknown skill id returns 404 for an authorized member', async () => {
    const token = await signIn('admin')
    expect((await itemCall('GET', token, SKILL_UNKNOWN)).status).toBe(404)
  })
})

describe('authentication', () => {
  test('requests without a valid session token are refused', async () => {
    const response = await LIST.GET(new NextRequest('https://app.test/api/v1/ai/skills'), { params: Promise.resolve({}) })
    expect([401, 403]).toContain(response.status)
  })
})
