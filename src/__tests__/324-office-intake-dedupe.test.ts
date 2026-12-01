import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { NextRequest } from 'next/server'
import { supabaseAdmin } from '@/lib/db'
import { createFakeDb, startSessionAuth, type Row, type Tables } from './session-route-fixture'
import * as SNAPSHOT_ROUTE from '@/app/api/v1/virtual-office/route'
import * as AGENTS_ROUTE from '@/app/api/v1/virtual-office/agents/route'
import * as PUBLIC_INTAKE from '@/app/api/webhooks/office/intake/[token]/route'
import { OFFICE_SAMPLE_WEBHOOK_PAYLOAD } from '@/lib/office-types'
import { claimIntakeEvent, intakeEventKey, secretsMatch } from '@/services/virtual-office/office-intake-guard'

// The same event delivered twice starts one run. The intake is public, so it also refuses oversized bodies and compares
// its secret without leaking timing.

mock.module('@/services/virtual-office/desk-agent-runner', () => ({
  runDeskAgentOnModel: async () => ({ ok: true, response: 'Test desk answer.', model: 'test-model', provider: 'test', tokens: 12, usage: {} }),
}))

describe('event keys and secrets (pure)', () => {
  test('the sender\'s own id wins; otherwise the exact body decides', () => {
    const none = new Headers()
    expect(intakeEventKey(new Headers({ 'idempotency-key': 'abc-1' }), {}, '{}')).toBe('key:abc-1')
    expect(intakeEventKey(new Headers({ 'x-event-id': 'evt-9' }), {}, '{}')).toBe('key:evt-9')
    expect(intakeEventKey(none, { event_id: 'e-1' }, '{"event_id":"e-1"}')).toBe('field:e-1')
    expect(intakeEventKey(none, { eventId: 42 }, '')).toBe('field:42')
    const a = intakeEventKey(none, {}, '{"a":1}'), b = intakeEventKey(none, {}, '{"a":1}'), c = intakeEventKey(none, {}, '{"a":2}')
    expect(a).toBe(b)
    expect(a).not.toBe(c)
    expect(a.startsWith('body:')).toBe(true)
    expect(intakeEventKey(new Headers({ 'idempotency-key': 'x'.repeat(500) }), {}, '').length).toBeLessThanOrEqual(200)
  })
  test('secrets are compared exactly, including different lengths', () => {
    expect(secretsMatch('s3cret', 's3cret')).toBe(true)
    expect(secretsMatch('s3cret', 's3creT')).toBe(false)
    expect(secretsMatch('s3cret', 's3cret-longer')).toBe(false)
    expect(secretsMatch('', 'x')).toBe(false)
  })
})

const original = { from: (supabaseAdmin as any).from, rpc: (supabaseAdmin as any).rpc }
const tables: Tables = {}
const auth = { current: null as Awaited<ReturnType<typeof startSessionAuth>> | null }
let eventStoreBroken = false

beforeAll(async () => {
  auth.current = await startSessionAuth()
  const fake = createFakeDb(tables)
  ;(supabaseAdmin as any).rpc = fake.rpc
  // The in-memory database has no unique constraints, so the one on (org_id, event_key) is imitated here.
  ;(supabaseAdmin as any).from = (table: string) => {
    const builder = fake.from(table)
    if (table !== 'office_intake_events') return builder
    const insert = builder.insert.bind(builder)
    builder.insert = (row: Row) => {
      if (eventStoreBroken) return Promise.resolve({ data: null, error: { code: 'XX000', message: 'store down' } })
      const clash = (tables.office_intake_events ?? []).some((r: Row) => r.org_id === row.org_id && r.event_key === row.event_key)
      return clash ? Promise.resolve({ data: null, error: { code: '23505', message: 'duplicate key' } }) : insert(row)
    }
    return builder
  }
})
afterAll(() => {
  auth.current?.stop()
  ;(supabaseAdmin as any).from = original.from
  ;(supabaseAdmin as any).rpc = original.rpc
})

let counter = 0
async function signIn(orgId: string) {
  const userId = `intake-user-${++counter}`
  tables.profiles.push({ id: userId, org_id: orgId, email: `${userId}@example.com` })
  tables.organization_members.push({ id: `member-${counter}`, org_id: orgId, user_id: userId, email: `${userId}@example.com`, role: 'owner', status: 'active' })
  return auth.current!.mint(userId)
}
beforeEach(() => {
  for (const key of Object.keys(tables)) delete tables[key]
  Object.assign(tables, { profiles: [], organization_members: [] })
  eventStoreBroken = false
})

const get = (token: string, path: string) => new NextRequest(`http://localhost${path}`, { headers: { authorization: `Bearer ${token}` } })
const post = (token: string, path: string, body: Record<string, unknown>) => new NextRequest(`http://localhost${path}`, { method: 'POST', body: JSON.stringify(body), headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' } })
const intakePath = (orgId?: string) => String(((tables.office_workflow_nodes ?? []).find((n: Row) => n.type === 'trigger_webhook' && (!orgId || n.org_id === orgId))?.config as Row).endpointPath)
const intake = (body: unknown, headers: Record<string, string> = {}, orgId?: string) =>
  PUBLIC_INTAKE.POST(new NextRequest(`http://localhost${intakePath(orgId)}`, { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body), headers: { 'content-type': 'application/json', ...headers } }))

async function staffedOffice(orgId: string) {
  const token = await signIn(orgId)
  await SNAPSHOT_ROUTE.GET(get(token, '/api/v1/virtual-office'), { params: Promise.resolve({}) } as never)
  for (const code of ['DESK-01', 'DESK-02', 'DESK-03', 'DESK-04']) {
    const hire = await AGENTS_ROUTE.POST(post(token, '/api/v1/virtual-office/agents', { name: `Agent ${code} ${++counter}`, roleTitle: 'Specialist', deskCode: code }), { params: Promise.resolve({}) } as never) as Response
    expect(hire.status).toBe(200)
  }
  return token
}
const runCount = () => tables.virtual_office_runs?.length ?? 0

describe('the intake starts one run per event', () => {
  test('the same body delivered twice starts one run and the second answer points at it', async () => {
    await staffedOffice('org-dup')
    const first = await intake(OFFICE_SAMPLE_WEBHOOK_PAYLOAD)
    const second = await intake(OFFICE_SAMPLE_WEBHOOK_PAYLOAD)
    expect(first.status).toBe(200)
    expect(second.status).toBe(200)
    const a = (await first.json()).data, b = (await second.json()).data
    expect(a.duplicate).toBeUndefined()
    expect(b.duplicate).toBe(true)
    expect(b.runId).toBe(a.runId)
    expect(runCount()).toBe(1)
  })

  test('the sender\'s Idempotency-Key decides, even if the body differs', async () => {
    await staffedOffice('org-key')
    const a = await intake({ ...OFFICE_SAMPLE_WEBHOOK_PAYLOAD, attempt: 1 }, { 'Idempotency-Key': 'evt-100' })
    const b = await intake({ ...OFFICE_SAMPLE_WEBHOOK_PAYLOAD, attempt: 2 }, { 'Idempotency-Key': 'evt-100' })
    expect((await b.json()).data.duplicate).toBe(true)
    expect(a.status).toBe(200)
    expect(runCount()).toBe(1)
  })

  test('different events each start their own run', async () => {
    await staffedOffice('org-two')
    await intake(OFFICE_SAMPLE_WEBHOOK_PAYLOAD, { 'Idempotency-Key': 'evt-1' })
    await intake(OFFICE_SAMPLE_WEBHOOK_PAYLOAD, { 'Idempotency-Key': 'evt-2' })
    await intake({ ...OFFICE_SAMPLE_WEBHOOK_PAYLOAD, lead: { ...(OFFICE_SAMPLE_WEBHOOK_PAYLOAD.lead as object), message: 'A different enquiry' } })
    expect(runCount()).toBe(3)
  })

  test('the same event key in two organizations is two different events', async () => {
    expect((await claimIntakeEvent('org-a', 'key:same')).status).toBe('acquired')
    expect((await claimIntakeEvent('org-b', 'key:same')).status).toBe('acquired')
    expect((await claimIntakeEvent('org-a', 'key:same')).status).toBe('duplicate')
  })

  test('a run that could not start releases the event, so the sender\'s retry is processed', async () => {
    const token = await signIn('org-retry')
    await SNAPSHOT_ROUTE.GET(get(token, '/api/v1/virtual-office'), { params: Promise.resolve({}) } as never)
    // No one is seated yet, so the guardrail refuses the run.
    const refused = await intake(OFFICE_SAMPLE_WEBHOOK_PAYLOAD, { 'Idempotency-Key': 'evt-retry' })
    expect(refused.status).toBe(409)
    expect(runCount()).toBe(0)
    expect((tables.office_intake_events ?? []).length).toBe(0)
    for (const code of ['DESK-01', 'DESK-02', 'DESK-03', 'DESK-04']) {
      await AGENTS_ROUTE.POST(post(token, '/api/v1/virtual-office/agents', { name: `Agent ${code} ${++counter}`, roleTitle: 'Specialist', deskCode: code }), { params: Promise.resolve({}) } as never)
    }
    const retried = await intake(OFFICE_SAMPLE_WEBHOOK_PAYLOAD, { 'Idempotency-Key': 'evt-retry' })
    expect(retried.status).toBe(200)
    expect((await retried.json()).data.duplicate).toBeUndefined()
    expect(runCount()).toBe(1)
  })

  test('if the event cannot be recorded it is not processed', async () => {
    await staffedOffice('org-down')
    eventStoreBroken = true
    const response = await intake(OFFICE_SAMPLE_WEBHOOK_PAYLOAD)
    expect(response.status).toBe(503)
    expect(runCount()).toBe(0)
  })

  test('an oversized body is refused before anything is read or recorded', async () => {
    await staffedOffice('org-big')
    const response = await intake(JSON.stringify({ filler: 'x'.repeat(300 * 1024) }))
    expect(response.status).toBe(413)
    expect(runCount()).toBe(0)
    expect((tables.office_intake_events ?? []).length).toBe(0)
  })

  test('the Send sample button adds a fresh id each time, so every click is its own run', () => {
    const hook = readFileSync('src/components/office/floor/use-office-floor.ts', 'utf8')
    expect(hook).toContain('eventId: `sample-${crypto.randomUUID()}`')
  })
})

describe('the migration matches the code', () => {
  test('0194 creates a service-role-only table unique per organization and event', () => {
    const sql = readFileSync('supabase/migrations/0194_office_intake_events.sql', 'utf8')
    expect(sql).toContain('unique (org_id, event_key)')
    expect(sql).toContain('enable row level security')
    expect(sql).toContain('revoke all on public.office_intake_events from public, anon, authenticated')
    expect(readFileSync('src/lib/db.ts', 'utf8')).toContain("office_intake_events: 'office_intake_events'")
  })
})
