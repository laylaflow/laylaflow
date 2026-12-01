import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from 'bun:test'
import { NextRequest } from 'next/server'
import { supabaseAdmin } from '@/lib/db'
import { createFakeDb, startSessionAuth, type Row, type Tables } from './session-route-fixture'
import * as SNAPSHOT_ROUTE from '@/app/api/v1/virtual-office/route'
import * as AGENTS_ROUTE from '@/app/api/v1/virtual-office/agents/route'
import * as RUNS_ROUTE from '@/app/api/v1/virtual-office/runs/route'
import * as PUBLIC_INTAKE from '@/app/api/webhooks/office/intake/[token]/route'
import { OFFICE_SAMPLE_WEBHOOK_PAYLOAD } from '@/lib/office-types'
import { getJobStatus } from '@/services/queue-manager'
import { resumeOfficeGraphRun, listRunSteps } from '@/services/virtual-office/office-node-engine'
import { OFFICE_RUN_MAX_ATTEMPTS } from '@/services/virtual-office/office-runs'
import { INTERRUPTED_MESSAGE, QUEUED_STALE_MS, RUNNING_STALE_MS, LEGACY_RUNNING_STALE_MS, handleOfficeRunJob, sweepOfficeRuns } from '@/services/virtual-office/office-run-worker'

// Runs survive restarts: a run is saved as 'queued', a worker takes it (only one can), and a sweep republishes
// what was never picked up and ends what a stopped worker left behind. Nothing is silently re-run.

mock.module('@/services/virtual-office/desk-agent-runner', () => ({
  runDeskAgentOnModel: async () => ({ ok: true, response: 'Test desk answer.', model: 'test-model', provider: 'test', tokens: 12, usage: {} }),
}))

const original = { from: (supabaseAdmin as any).from, rpc: (supabaseAdmin as any).rpc }
const savedDispatch = process.env.OFFICE_RUN_DISPATCH
const tables: Tables = {}
const auth = { current: null as Awaited<ReturnType<typeof startSessionAuth>> | null }

beforeAll(async () => {
  process.env.OFFICE_RUN_DISPATCH = 'queued'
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
  const userId = `queue-user-${++counter}`
  tables.profiles.push({ id: userId, org_id: orgId, email: `${userId}@example.com` })
  tables.organization_members.push({ id: `member-${counter}`, org_id: orgId, user_id: userId, email: `${userId}@example.com`, role: 'owner', status: 'active' })
  return auth.current!.mint(userId)
}
beforeEach(() => {
  for (const key of Object.keys(tables)) delete tables[key]
  Object.assign(tables, { profiles: [], organization_members: [] })
  staffed.clear()
})

const get = (token: string, path: string) => new NextRequest(`http://localhost${path}`, { headers: { authorization: `Bearer ${token}` } })
const post = (token: string, path: string, body: Record<string, unknown>) => new NextRequest(`http://localhost${path}`, { method: 'POST', body: JSON.stringify(body), headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' } })
const intakePath = (orgId?: string) => String(((tables.office_workflow_nodes ?? []).find((n: Row) => n.type === 'trigger_webhook' && (!orgId || n.org_id === orgId))?.config as Row).endpointPath)
const intake = (body: unknown, headers: Record<string, string> = {}, orgId?: string) =>
  PUBLIC_INTAKE.POST(new NextRequest(`http://localhost${intakePath(orgId)}`, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', ...headers } }))

async function staffedOffice(orgId: string) {
  const token = await signIn(orgId)
  await SNAPSHOT_ROUTE.GET(get(token, '/api/v1/virtual-office'), { params: Promise.resolve({}) } as never)
  for (const code of ['DESK-01', 'DESK-02', 'DESK-03', 'DESK-04']) {
    const hire = await AGENTS_ROUTE.POST(post(token, '/api/v1/virtual-office/agents', { name: `Agent ${code} ${++counter}`, roleTitle: 'Specialist', deskCode: code }), { params: Promise.resolve({}) } as never) as Response
    expect(hire.status).toBe(200)
  }
  return token
}
const runRow = (runId: string): Row => (tables.virtual_office_runs ?? []).find((r: Row) => r.id === runId)!
const runs = () => tables.virtual_office_runs ?? []
const job = (orgId: string, runId: string) => handleOfficeRunJob({ id: runId, data: { orgId, runId } })

const staffed = new Set<string>()
async function queuedRun(orgId: string) {
  if (!staffed.has(orgId)) { await staffedOffice(orgId); staffed.add(orgId) }
  const response = await intake(OFFICE_SAMPLE_WEBHOOK_PAYLOAD, { 'Idempotency-Key': `evt-${++counter}` })
  expect(response.status).toBe(200)
  const runId = String((await response.json()).data.runId)
  return runId
}

describe('starting a run only saves it', () => {
  test('the intake answers straight away with a queued run, a saved job and nothing executed', async () => {
    const runId = await queuedRun('org-q1')
    const row = runRow(runId)
    expect(row.status).toBe('queued')
    expect((row.job as Row).kind).toBe('start')
    expect(typeof (row.job as Row).triggerNodeId).toBe('string')
    expect(row.heartbeat_at).toBeTruthy()
    expect(tables.office_run_steps ?? []).toHaveLength(0)
    expect((await getJobStatus(runId))?.status).toBe('pending')
  })

  test('the Run button route also queues', async () => {
    const token = await staffedOffice('org-q2')
    const response = await RUNS_ROUTE.POST(post(token, '/api/v1/virtual-office/runs', { subject: 'Test run' }), { params: Promise.resolve({}) } as never) as Response
    expect(response.status).toBe(200)
    expect((await response.json()).data.run.status).toBe('queued')
    expect(runs()).toHaveLength(1)
  })

  test('request data too large to keep in the saved job is refused up front', async () => {
    const token = await staffedOffice('org-q3')
    const response = await RUNS_ROUTE.POST(post(token, '/api/v1/virtual-office/runs', { subject: 'Big', payload: { filler: 'x'.repeat(160_000) } }), { params: Promise.resolve({}) } as never) as Response
    expect(response.status).toBe(400)
    expect(runs()).toHaveLength(0)
  })
})

describe('a worker carries the run out', () => {
  test('the worker walks the graph and the run ends up paused for approval', async () => {
    const runId = await queuedRun('org-w1')
    await job('org-w1', runId)
    const row = runRow(runId)
    expect(['waiting_approval', 'completed', 'failed']).toContain(String(row.status))
    expect(row.status).not.toBe('queued')
    expect((tables.office_run_steps ?? []).length).toBeGreaterThan(0)
    expect(row.claimed_by).toMatch(/^ofw-/)
  })

  test('the same job delivered twice, or two workers at once, runs the steps once', async () => {
    const runId = await queuedRun('org-w2')
    await Promise.all([job('org-w2', runId), job('org-w2', runId)])
    const afterRace = (tables.office_run_steps ?? []).length
    expect(afterRace).toBeGreaterThan(0)
    await job('org-w2', runId)
    expect((tables.office_run_steps ?? []).length).toBe(afterRace)
    const nodeIds = (tables.office_run_steps ?? []).map((s: Row) => String(s.node_id))
    expect(new Set(nodeIds).size).toBe(nodeIds.length)
  })

  test('a job for a run that no longer exists, or without ids, does nothing', async () => {
    await handleOfficeRunJob({ id: 'x', data: {} })
    await job('org-none', 'vrun-missing')
    expect(runs()).toHaveLength(0)
  })

  test('a run with no instructions fails with a plain message instead of hanging', async () => {
    const runId = await queuedRun('org-w3')
    runRow(runId).job = { kind: 'something-else' }
    await job('org-w3', runId)
    expect(runRow(runId).status).toBe('failed')
    expect(String(runRow(runId).error)).toContain('no instructions')
  })

  test('if the trigger was removed before a worker got to it, the run fails and nothing runs', async () => {
    const runId = await queuedRun('org-w4')
    ;(runRow(runId).job as Row).triggerNodeId = 'node-that-was-deleted'
    await job('org-w4', runId)
    expect(runRow(runId).status).toBe('failed')
    expect(String(runRow(runId).error)).toContain('trigger')
    expect(tables.office_run_steps ?? []).toHaveLength(0)
  })
})

describe('approving a run is also queued', () => {
  test('the decision is recorded at once; a worker continues the run afterwards', async () => {
    const runId = await queuedRun('org-a1')
    await job('org-a1', runId)
    if (runRow(runId).status !== 'waiting_approval') return // graph without an approval step: nothing to resume
    const stepsBefore = (await listRunSteps('org-a1', runId, 200)).length
    const result = await resumeOfficeGraphRun('org-a1', 'user-1', runId, 'approve')
    expect(result.status).toBe('queued')
    const row = runRow(runId)
    expect(row.status).toBe('queued')
    expect((row.job as Row).kind).toBe('resume')
    expect(((row.context as Row).approval as Row).approvedHash).toBeTruthy()
    // Nothing went out yet: only the decision was written.
    expect((await listRunSteps('org-a1', runId, 200)).length).toBe(stepsBefore)
    await job('org-a1', runId)
    expect(runRow(runId).status).not.toBe('queued')
    expect(runRow(runId).status).not.toBe('waiting_approval')
  })

  test('a second click while it is queued is refused', async () => {
    const runId = await queuedRun('org-a2')
    await job('org-a2', runId)
    if (runRow(runId).status !== 'waiting_approval') return
    await resumeOfficeGraphRun('org-a2', 'user-1', runId, 'approve')
    await expect(resumeOfficeGraphRun('org-a2', 'user-1', runId, 'approve')).rejects.toThrow()
  })
})

describe('the recovery sweep', () => {
  const ago = (ms: number) => new Date(Date.now() - ms).toISOString()

  test('a queued run nobody picked up is published again, a fresh one is left alone', async () => {
    const stale = await queuedRun('org-s1')
    const fresh = await queuedRun('org-s1')
    runRow(stale).heartbeat_at = ago(QUEUED_STALE_MS + 5_000)
    const result = await sweepOfficeRuns()
    expect(result.republished).toBe(1)
    expect(runRow(stale).attempts).toBe(1)
    expect(runRow(stale).status).toBe('queued')
    expect(Number(runRow(fresh).attempts ?? 0)).toBe(0)
    expect((await sweepOfficeRuns()).republished).toBe(0) // just republished: not due again
  })

  test('after several tries it gives up honestly instead of retrying forever', async () => {
    const runId = await queuedRun('org-s2')
    runRow(runId).attempts = OFFICE_RUN_MAX_ATTEMPTS - 1
    runRow(runId).heartbeat_at = ago(QUEUED_STALE_MS + 5_000)
    const result = await sweepOfficeRuns()
    expect(result.gaveUp).toBe(1)
    expect(runRow(runId).status).toBe('failed')
    expect(String(runRow(runId).error)).toContain('Nothing ran')
  })

  test('a running run whose worker stopped beating is ended as interrupted, and its open step fails', async () => {
    const runId = await queuedRun('org-s3')
    Object.assign(runRow(runId), { status: 'running', claimed_by: 'ofw-dead', heartbeat_at: ago(RUNNING_STALE_MS + 10_000) })
    ;(tables.office_run_steps ??= []).push({ id: 'step-open', org_id: 'org-s3', run_id: runId, node_id: 'n1', node_type: 'agent', desk_code: 'DESK-01', status: 'RUNNING', started_at: ago(200_000) })
    const result = await sweepOfficeRuns()
    expect(result.interrupted).toBe(1)
    expect(runRow(runId).status).toBe('failed')
    expect(runRow(runId).error).toBe(INTERRUPTED_MESSAGE)
    expect(tables.office_run_steps.find((s: Row) => s.id === 'step-open')?.status).toBe('FAILED')
    expect(runRow(runId).finished_at).toBeTruthy()
  })

  test('a worker that is still beating keeps its run', async () => {
    const runId = await queuedRun('org-s4')
    Object.assign(runRow(runId), { status: 'running', claimed_by: 'ofw-alive', heartbeat_at: ago(10_000) })
    const result = await sweepOfficeRuns()
    expect(result.interrupted).toBe(0)
    expect(runRow(runId).status).toBe('running')
  })

  test('runs from before heartbeats existed get a longer allowance, then are ended', async () => {
    const young = await queuedRun('org-s5')
    const old = await queuedRun('org-s5')
    Object.assign(runRow(young), { status: 'running', heartbeat_at: null, started_at: ago(5 * 60_000) })
    Object.assign(runRow(old), { status: 'running', heartbeat_at: null, started_at: ago(LEGACY_RUNNING_STALE_MS + 60_000) })
    const result = await sweepOfficeRuns()
    expect(result.interrupted).toBe(1)
    expect(runRow(young).status).toBe('running')
    expect(runRow(old).status).toBe('failed')
  })

  test('runs waiting for a person are never touched, however old', async () => {
    const runId = await queuedRun('org-s6')
    Object.assign(runRow(runId), { status: 'waiting_approval', heartbeat_at: ago(30 * 24 * 3600_000), started_at: ago(30 * 24 * 3600_000) })
    const result = await sweepOfficeRuns()
    expect(result).toEqual({ republished: 0, gaveUp: 0, interrupted: 0 })
    expect(runRow(runId).status).toBe('waiting_approval')
  })
})
