import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from 'bun:test'
import { NextRequest } from 'next/server'
import { supabaseAdmin } from '@/lib/db'
import { createFakeDb, startSessionAuth, type Row, type Tables } from './session-route-fixture'
import * as SNAPSHOT_ROUTE from '@/app/api/v1/virtual-office/route'
import * as AGENTS_ROUTE from '@/app/api/v1/virtual-office/agents/route'
import * as PUBLIC_INTAKE from '@/app/api/webhooks/office/intake/[token]/route'
import * as LEGACY_INTAKE from '@/app/api/webhooks/office/intake/route'
import * as SAMPLE_ROUTE from '@/app/api/v1/virtual-office/webhooks/intake/route'
import { OFFICE_SAMPLE_WEBHOOK_PAYLOAD } from '@/lib/office-types'
import { LEGACY_INTAKE_PATH, createNode, updateNode } from '@/services/virtual-office/office-node-engine'

// An office's webhook address belongs to that office alone. A request can only land where its exact address says,
// and an address more than one office holds is refused rather than handed to whichever came first.

mock.module('@/services/virtual-office/desk-agent-runner', () => ({
  runDeskAgentOnModel: async () => ({ ok: true, response: 'Test desk answer.', model: 'test-model', provider: 'test', tokens: 12, usage: {} }),
}))

const original = { from: (supabaseAdmin as any).from, rpc: (supabaseAdmin as any).rpc }
const savedDispatch = process.env.OFFICE_RUN_DISPATCH
const tables: Tables = {}
const auth = { current: null as Awaited<ReturnType<typeof startSessionAuth>> | null }

beforeAll(async () => {
  process.env.OFFICE_RUN_DISPATCH = 'inline'
  auth.current = await startSessionAuth()
  const fake = createFakeDb(tables)
  ;(supabaseAdmin as any).rpc = fake.rpc
  ;(supabaseAdmin as any).from = fake.from
})
afterAll(() => {
  if (savedDispatch === undefined) delete process.env.OFFICE_RUN_DISPATCH
  else process.env.OFFICE_RUN_DISPATCH = savedDispatch
  auth.current?.stop()
  ;(supabaseAdmin as any).from = original.from
  ;(supabaseAdmin as any).rpc = original.rpc
})

let counter = 0
async function signIn(orgId: string) {
  const userId = `iso-user-${++counter}`
  tables.profiles.push({ id: userId, org_id: orgId, email: `${userId}@example.com` })
  tables.organization_members.push({ id: `member-${counter}`, org_id: orgId, user_id: userId, email: `${userId}@example.com`, role: 'owner', status: 'active' })
  return auth.current!.mint(userId)
}
beforeEach(() => {
  for (const key of Object.keys(tables)) delete tables[key]
  Object.assign(tables, { profiles: [], organization_members: [] })
})

const get = (token: string, path: string) => new NextRequest(`http://localhost${path}`, { headers: { authorization: `Bearer ${token}` } })
const post = (token: string, path: string, body: Record<string, unknown>) => new NextRequest(`http://localhost${path}`, { method: 'POST', body: JSON.stringify(body), headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' } })

async function staffedOffice(orgId: string) {
  const token = await signIn(orgId)
  await SNAPSHOT_ROUTE.GET(get(token, '/api/v1/virtual-office'), { params: Promise.resolve({}) } as never)
  for (const code of ['DESK-01', 'DESK-02', 'DESK-03', 'DESK-04']) {
    const hire = await AGENTS_ROUTE.POST(post(token, '/api/v1/virtual-office/agents', { name: `Agent ${code} ${++counter}`, roleTitle: 'Specialist', deskCode: code }), { params: Promise.resolve({}) } as never) as Response
    expect(hire.status).toBe(200)
  }
  return token
}
const trigger = (orgId: string) => (tables.office_workflow_nodes ?? []).find((n: Row) => n.org_id === orgId && n.type === 'trigger_webhook')!
const pathOf = (orgId: string) => String((trigger(orgId).config as Row).endpointPath)
const send = (path: string, headers: Record<string, string> = {}, route: { POST: (r: NextRequest) => Promise<Response> } = PUBLIC_INTAKE as never) =>
  route.POST(new NextRequest(`http://localhost${path}`, { method: 'POST', body: JSON.stringify(OFFICE_SAMPLE_WEBHOOK_PAYLOAD), headers: { 'content-type': 'application/json', ...headers } }))
const runsOf = (orgId: string) => (tables.virtual_office_runs ?? []).filter((r: Row) => r.org_id === orgId)

describe('every office gets its own private address', () => {
  test('two offices have different, unguessable addresses and neither uses the shared default', async () => {
    await staffedOffice('org-a'); await staffedOffice('org-b')
    expect(pathOf('org-a')).not.toBe(pathOf('org-b'))
    for (const org of ['org-a', 'org-b']) {
      expect(pathOf(org)).toMatch(/^\/api\/webhooks\/office\/intake\/[A-Za-z0-9_-]{20,}$/)
      expect(pathOf(org)).not.toBe(LEGACY_INTAKE_PATH)
    }
  })

  test('a request to one office\'s address starts a run in that office only', async () => {
    await staffedOffice('org-a'); await staffedOffice('org-b')
    expect((await send(pathOf('org-b'))).status).toBe(200)
    expect(runsOf('org-b')).toHaveLength(1)
    expect(runsOf('org-a')).toHaveLength(0)
    expect((await send(pathOf('org-a'))).status).toBe(200)
    expect(runsOf('org-a')).toHaveLength(1)
    expect(runsOf('org-b')).toHaveLength(1)
  })

  test('an unknown address finds nothing', async () => {
    await staffedOffice('org-a')
    expect((await send('/api/webhooks/office/intake/not-a-real-code-at-all-1234')).status).toBe(404)
    expect(runsOf('org-a')).toHaveLength(0)
  })

  test('the right address with the wrong secret is refused', async () => {
    await staffedOffice('org-a')
    ;(trigger('org-a').config as Row).secretHeader = 'x-office-secret: s3cret'
    expect((await send(pathOf('org-a'), { 'x-office-secret': 'wrong' })).status).toBe(401)
    expect(runsOf('org-a')).toHaveLength(0)
    expect((await send(pathOf('org-a'), { 'x-office-secret': 's3cret' })).status).toBe(200)
    expect(runsOf('org-a')).toHaveLength(1)
  })
})

describe('the old shared address never guesses', () => {
  test('when two offices hold it, a request is refused and lands in neither', async () => {
    await staffedOffice('org-a'); await staffedOffice('org-b')
    ;(trigger('org-a').config as Row).endpointPath = LEGACY_INTAKE_PATH
    ;(trigger('org-b').config as Row).endpointPath = LEGACY_INTAKE_PATH
    const response = await send(LEGACY_INTAKE_PATH, {}, LEGACY_INTAKE as never)
    expect(response.status).toBe(409)
    expect(runsOf('org-a')).toHaveLength(0)
    expect(runsOf('org-b')).toHaveLength(0)
  })

  test('an office that is the only holder of it is accepted only with its secret header', async () => {
    await staffedOffice('org-a'); await staffedOffice('org-b')
    ;(trigger('org-a').config as Row).endpointPath = LEGACY_INTAKE_PATH
    // Without a secret the shared address is just a guessable URL, so nobody gets in.
    expect((await send(LEGACY_INTAKE_PATH, {}, LEGACY_INTAKE as never)).status).toBe(401)
    expect(runsOf('org-a')).toHaveLength(0)
    ;(trigger('org-a').config as Row).secretHeader = 'x-office-secret: s3cret'
    expect((await send(LEGACY_INTAKE_PATH, { 'x-office-secret': 'wrong' }, LEGACY_INTAKE as never)).status).toBe(401)
    expect((await send(LEGACY_INTAKE_PATH, { 'x-office-secret': 's3cret' }, LEGACY_INTAKE as never)).status).toBe(200)
    expect(runsOf('org-a')).toHaveLength(1)
    expect(runsOf('org-b')).toHaveLength(0)
  })

  test('a similar-looking address does not match by suffix', async () => {
    await staffedOffice('org-a')
    const real = pathOf('org-a')
    expect((await send(`/prefix${real}`)).status).toBe(404)
    expect((await send(real.slice(0, -3))).status).toBe(404)
    expect(runsOf('org-a')).toHaveLength(0)
  })
})

describe('addresses cannot be taken from another office', () => {
  test('an office cannot move its trigger onto an address another office holds', async () => {
    await staffedOffice('org-a'); await staffedOffice('org-b')
    const config = { ...(trigger('org-b').config as Row), endpointPath: pathOf('org-a') }
    await expect(updateNode('org-b', String(trigger('org-b').id), { config })).rejects.toThrow('already in use')
    expect(pathOf('org-b')).not.toBe(pathOf('org-a'))
    await expect(createNode('org-b', { type: 'trigger_webhook', config: { endpointPath: pathOf('org-a') } })).rejects.toThrow('already in use')
  })

  test('asking for the shared default, or nothing, gives a fresh private address', async () => {
    await staffedOffice('org-a')
    const made = await createNode('org-a', { type: 'trigger_webhook', config: { endpointPath: LEGACY_INTAKE_PATH } })
    expect((made.config as { endpointPath: string }).endpointPath).toMatch(/^\/api\/webhooks\/office\/intake\/[A-Za-z0-9_-]{20,}$/)
    const empty = await createNode('org-a', { type: 'trigger_webhook', config: {} })
    expect((empty.config as { endpointPath: string }).endpointPath).not.toBe((made.config as { endpointPath: string }).endpointPath)
  })

  test('addresses outside the intake, or too short to be private, are refused', async () => {
    await staffedOffice('org-a')
    for (const endpointPath of ['/etc/passwd', '/api/webhooks/office/intake/short', '/api/webhooks/other/aaaaaaaaaaaaaaaaaaaa']) {
      await expect(createNode('org-a', { type: 'trigger_webhook', config: { endpointPath } })).rejects.toThrow()
    }
  })

  test('saving a trigger again keeps its address', async () => {
    await staffedOffice('org-a')
    const before = pathOf('org-a')
    await updateNode('org-a', String(trigger('org-a').id), { config: { ...(trigger('org-a').config as Row) } })
    expect(pathOf('org-a')).toBe(before)
  })
})

describe('the Send sample button always lands in the caller\'s own office', () => {
  test('a signed-in member of office B sends a sample and only office B gets a run', async () => {
    await staffedOffice('org-a')
    const tokenB = await staffedOffice('org-b')
    const response = await SAMPLE_ROUTE.POST(post(tokenB, '/api/v1/virtual-office/webhooks/intake', { ...OFFICE_SAMPLE_WEBHOOK_PAYLOAD, eventId: 'sample-1' }), { params: Promise.resolve({}) } as never) as Response
    expect(response.status).toBe(200)
    expect(runsOf('org-b')).toHaveLength(1)
    expect(runsOf('org-a')).toHaveLength(0)
  })

  test('without signing in it is refused', async () => {
    await staffedOffice('org-a')
    const response = await SAMPLE_ROUTE.POST(new NextRequest('http://localhost/api/v1/virtual-office/webhooks/intake', { method: 'POST', body: JSON.stringify(OFFICE_SAMPLE_WEBHOOK_PAYLOAD), headers: { 'content-type': 'application/json' } }), { params: Promise.resolve({}) } as never) as Response
    expect([401, 403]).toContain(response.status)
    expect(runsOf('org-a')).toHaveLength(0)
  })
})
