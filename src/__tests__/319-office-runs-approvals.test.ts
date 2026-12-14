import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from 'bun:test'
import { NextRequest } from 'next/server'
import { supabaseAdmin } from '@/lib/db'
import { createFakeDb, startSessionAuth, type Row, type Tables } from './session-route-fixture'
import * as SNAPSHOT_ROUTE from '@/app/api/v1/virtual-office/route'
import * as RUNS_ROUTE from '@/app/api/v1/virtual-office/runs/route'
import * as APPROVALS_ROUTE from '@/app/api/v1/virtual-office/approvals/[runId]/route'
import * as CONTROLS_ROUTE from '@/app/api/v1/virtual-office/controls/route'
import * as DESK_ROUTE from '@/app/api/v1/virtual-office/desks/[deskId]/route'
import * as AGENTS_ROUTE from '@/app/api/v1/virtual-office/agents/route'
import * as AGENT_DETAIL_ROUTE from '@/app/api/v1/virtual-office/agents/[agentId]/route'
import { startOfficeRun } from '@/services/virtual-office/office-runs'

// Desk agents call a real model in production. These tests walk the graph, so the model call is replaced with a fixed answer.
mock.module('@/services/virtual-office/desk-agent-runner', () => ({
  runDeskAgentOnModel: async () => ({ ok: true, response: 'Test desk answer.', model: 'test-model', provider: 'test', tokens: 12, usage: {} }),
}))

// The office run lifecycle: the packet walks DESK-01 → 02 → 03 and pauses at
// DESK-04 pending approval at DESK-05; approve/edit/reject complete or cancel
// the run. Guardrails (open seats, paused office, per-workflow run cap) stop
// runs before they start, and every transition persists an event.

const original = {
  from: (supabaseAdmin as any).from,
  rpc: (supabaseAdmin as any).rpc,
}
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

let counter = 0
async function signIn(role: 'owner' | 'admin' | 'member' = 'owner', orgId = 'org-a') {
  const userId = `office-run-user-${++counter}`
  tables.profiles.push({ id: userId, org_id: orgId, email: `${userId}@example.com` })
  tables.organization_members.push({
    id: `member-${counter}`,
    org_id: orgId,
    user_id: userId,
    email: `${userId}@example.com`,
    role,
    status: 'active',
  })
  return auth.current!.mint(userId)
}

beforeEach(() => {
  for (const key of Object.keys(tables)) delete tables[key]
  Object.assign(tables, { profiles: [], organization_members: [] })
})

function authedGet(token: string, path: string) {
  return new NextRequest(`http://localhost${path}`, { headers: { authorization: `Bearer ${token}` } })
}
function authedPost(token: string, path: string, body: Record<string, unknown>) {
  return new NextRequest(`http://localhost${path}`, {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
  })
}
function authedPatch(token: string, path: string, body: Record<string, unknown>) {
  return new NextRequest(`http://localhost${path}`, {
    method: 'PATCH',
    body: JSON.stringify(body),
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
  })
}

const AGENT_ROUTE_ANY = (req: NextRequest, agentId: string) =>
  (AGENT_DETAIL_ROUTE as Record<string, (req: NextRequest, ctx: unknown) => Promise<Response>>)[req.method as 'PATCH' | 'DELETE'](req, { params: Promise.resolve({ agentId }) })

async function routeParams(req: NextRequest): Promise<Response> {
  const url = new URL(req.url)
  const deskMatch = /\/desks\/([^/]+)$/.exec(url.pathname)
  const runMatch = /\/approvals\/([^/]+)$/.exec(url.pathname)
  const agentMatch = /\/agents\/([^/]+)$/.exec(url.pathname)
  if (deskMatch) return DESK_ROUTE.PATCH(req, { params: Promise.resolve({ deskId: deskMatch[1] }) } as never) as unknown as Promise<Response>
  if (runMatch) return APPROVALS_ROUTE.POST(req, { params: Promise.resolve({ runId: runMatch[1] }) } as never) as unknown as Promise<Response>
  if (agentMatch) return AGENT_ROUTE_ANY(req, agentMatch[1])
  return Promise.reject(new Error('no route matched ' + url.pathname))
}

async function seedFloor(token: string) {
  const response = await SNAPSHOT_ROUTE.GET(authedGet(token, '/api/v1/virtual-office'), { params: Promise.resolve({}) } as never) as Response
  expect(response.status).toBe(200)
  return (await response.json()).data
}

async function hireIntoEverySeat(token: string, orgId: string) {
  for (const code of ['DESK-01', 'DESK-02', 'DESK-03', 'DESK-04']) {
    const hireResponse = await AGENTS_ROUTE.POST(
      authedPost(token, '/api/v1/virtual-office/agents', { name: `Agent for ${code} ${counter}`, role: 'Specialist', deskCode: code }),
      { params: Promise.resolve({}) } as never,
    ) as Response
    expect(hireResponse.status).toBe(200)
  }
  void orgId
}

describe('office runs — the walk across pre-built desks', () => {
  test('guardrail: a run cannot start while pipeline desks are open seats', async () => {
    const token = await signIn('owner', 'org-guard')
    await seedFloor(token)
    const response = await RUNS_ROUTE.POST(
      authedPost(token, '/api/v1/virtual-office/runs', { subject: 'Blocked intake' }),
      { params: Promise.resolve({}) } as never,
    ) as Response
    expect(response.status).toBe(409)
    const body = await response.json()
    expect(body.success).toBe(false)
    expect(Array.isArray(body.details)).toBe(true)
    expect(body.details).toHaveLength(4)
    expect(body.details[0].message).toContain('open seat')
    expect(tables.virtual_office_runs?.length ?? 0).toBe(0)
  })

  test('run pauses at DESK-04 waiting for executive approval', async () => {
    const token = await signIn('owner', 'org-walk')
    await seedFloor(token)
    await hireIntoEverySeat(token, 'org-walk')

    const response = await RUNS_ROUTE.POST(
      authedPost(token, '/api/v1/virtual-office/runs', { subject: 'Enterprise pricing question' }),
      { params: Promise.resolve({}) } as never,
    ) as Response
    expect(response.status).toBe(200)
    const body = await response.json()
    const run = body.data.run
    expect(run.status).toBe('waiting_approval')
    expect(run.currentStage).toBe('approval')
    // The desk agents write the draft (a stub answers in this test); it must not be empty.
    expect(run.draftSummary).toBeString()
    expect(run.draftSummary.length).toBeGreaterThan(0)

    // Desk statuses persisted: 01–03 back to idle, 04 waiting sign-off.
    const desks = new Map<string, Row>(tables.virtual_office_desks.map((row: Row) => [row.desk_code, row]))
    expect(desks.get('DESK-01')!.status).toBe('IDLE')
    expect(desks.get('DESK-02')!.status).toBe('IDLE')
    expect(desks.get('DESK-03')!.status).toBe('IDLE')
    expect(desks.get('DESK-04')!.status).toBe('WAITING_APPROVAL')

    // Events persisted for the whole walk so far, including the archive pulses.
    const events = tables.virtual_office_desk_events.map((row: Row) => row.event)
    expect(events).toContain('run_started')
    expect(events.filter((event: string) => event === 'stage_completed').length).toBeGreaterThanOrEqual(3)
    expect(events).toContain('approval_requested')
    // KNOWN GAP (audit item 6): graph runs do not yet query the Shared Archive, so no 'knowledge_queried' pulses are recorded.
  })

  test('approve with no app connected fails honestly and sends nothing; reject cancels without sending', async () => {
    const token = await signIn('owner', 'org-decide')
    await seedFloor(token)
    await hireIntoEverySeat(token, 'org-decide')

    const startResponse = await RUNS_ROUTE.POST(
      authedPost(token, '/api/v1/virtual-office/runs', { subject: 'Approve me' }),
      { params: Promise.resolve({}) } as never,
    ) as Response
    const runId = (await startResponse.json()).data.run.id

    const approveResponse = await routeParams(
      authedPost(token, `/api/v1/virtual-office/approvals/${runId}`, { decision: 'approve' }),
    ) as Response
    expect(approveResponse.status).toBe(200)
    const approved = (await approveResponse.json()).data.run
    // The default dispatch step has no saved Gmail connection, so the run stops instead of pretending it sent.
    expect(approved.status).toBe('failed')

    const desks = new Map<string, Row>(tables.virtual_office_desks.map((row: Row) => [row.desk_code, row]))
    // The dispatch desk shows the failure instead of going back to idle.
    expect(desks.get('DESK-04')!.status).toBe('ERROR')
    const runRow = tables.virtual_office_runs.find((row: Row) => row.id === runId)!
    expect(runRow.status).toBe('failed')
    const events = tables.virtual_office_desk_events.map((row: Row) => row.event)
    expect(events).toContain('approval_decided')
    expect(events).toContain('stage_failed')
    expect(events).not.toContain('run_completed')
    const failure = tables.virtual_office_desk_events.find((row: Row) => row.event === 'stage_failed')!
    expect(String(failure.message)).toContain('saved connection')

    // Second run, rejected this time.
    const secondResponse = await RUNS_ROUTE.POST(
      authedPost(token, '/api/v1/virtual-office/runs', { subject: 'Reject me' }),
      { params: Promise.resolve({}) } as never,
    ) as Response
    const secondRunId = (await secondResponse.json()).data.run.id
    const rejectResponse = await routeParams(
      authedPost(token, `/api/v1/virtual-office/approvals/${secondRunId}`, { decision: 'reject' }),
    ) as Response
    expect(rejectResponse.status).toBe(200)
    const rejected = (await rejectResponse.json()).data.run
    expect(rejected.status).toBe('rejected')
    expect(tables.virtual_office_runs.find((row: Row) => row.id === secondRunId)!.status).toBe('rejected')
    expect(desks.get('DESK-04')!.status).toBe('IDLE')
  })

  test('fixed-pipeline approval is single-winner under concurrent decisions', async () => {
    const token = await signIn('owner', 'org-fixed-race')
    await seedFloor(token)
    await hireIntoEverySeat(token, 'org-fixed-race')

    // Start the fixed pipeline directly: it has no graph step trace, so the
    // approvals route uses decideApproval rather than graph resume.
    const run = await startOfficeRun('org-fixed-race', null, { subject: 'Concurrent fixed-pipeline approval' })
    const request = () => routeParams(
      authedPost(token, `/api/v1/virtual-office/approvals/${run.id}`, { decision: 'approve' }),
    )
    const responses = await Promise.all([request(), request()])
    expect(responses.map(response => response.status).sort()).toEqual([200, 400])
    const decisions = tables.virtual_office_desk_events.filter((row: Row) =>
      row.run_id === run.id && row.event === 'approval_decided',
    )
    expect(decisions).toHaveLength(1)
  })

  test('edit & approve persists the edited draft summary', async () => {
    const token = await signIn('owner', 'org-edit')
    await seedFloor(token)
    await hireIntoEverySeat(token, 'org-edit')
    const startResponse = await RUNS_ROUTE.POST(
      authedPost(token, '/api/v1/virtual-office/runs', { subject: 'Edit me' }),
      { params: Promise.resolve({}) } as never,
    ) as Response
    const runId = (await startResponse.json()).data.run.id
    const editResponse = await routeParams(
      authedPost(token, `/api/v1/virtual-office/approvals/${runId}`, { decision: 'edit_approve', editedSummary: 'Approved with a sharper tone and corrected pricing link.' }),
    ) as Response
    expect(editResponse.status).toBe(200)
    const runRow = tables.virtual_office_runs.find((row: Row) => row.id === runId)!
    // Nothing is sent without a connected app, but the executive's edited draft is still saved on the run.
    expect(runRow.status).toBe('failed')
    expect(runRow.draft_summary).toBe('Approved with a sharper tone and corrected pricing link.')
    const decidedEvent = tables.virtual_office_desk_events.find((row: Row) => row.event === 'approval_decided' && row.payload && row.payload.edited === true)
    expect(decidedEvent).toBeTruthy()
  })

  test('paused office refuses runs; controls endpoint pauses and resumes', async () => {
    const token = await signIn('owner', 'org-pause')
    await seedFloor(token)
    await hireIntoEverySeat(token, 'org-pause')

    const pauseResponse = await CONTROLS_ROUTE.PATCH(
      authedPatch(token, '/api/v1/virtual-office/controls', { paused: true }),
      { params: Promise.resolve({}) } as never,
    ) as Response
    expect(pauseResponse.status).toBe(200)
    expect((await pauseResponse.json()).data.controls.paused).toBe(true)

    const blocked = await RUNS_ROUTE.POST(
      authedPost(token, '/api/v1/virtual-office/runs', { subject: 'Should not run' }),
      { params: Promise.resolve({}) } as never,
    ) as Response
    expect(blocked.status).toBe(409)
    expect((await blocked.json()).error).toContain('paused')

    const resumeResponse = await CONTROLS_ROUTE.PATCH(
      authedPatch(token, '/api/v1/virtual-office/controls', { paused: false, maxRunsPerWorkflow: 5 }),
      { params: Promise.resolve({}) } as never,
    ) as Response
    expect(resumeResponse.status).toBe(200)
    expect((await resumeResponse.json()).data.controls).toEqual({ paused: false, maxRunsPerWorkflow: 5 })
  })

  test('per-workflow run cap is enforced within the 24h window', async () => {
    const token = await signIn('owner', 'org-cap')
    await seedFloor(token)
    await hireIntoEverySeat(token, 'org-cap')
    const workflowId = '11111111-1111-1111-1111-111111111111'
    tables.workflows = [{ id: workflowId, name: 'Intake flow', project_id: 'p1' }]
    await CONTROLS_ROUTE.PATCH(
      authedPatch(token, '/api/v1/virtual-office/controls', { maxRunsPerWorkflow: 2 }),
      { params: Promise.resolve({}) } as never,
    ) as Response

    for (let index = 0; index < 2; index++) {
      const response = await RUNS_ROUTE.POST(
        authedPost(token, '/api/v1/virtual-office/runs', { subject: `Capped run ${index}`, workflowId }),
        { params: Promise.resolve({}) } as never,
      ) as Response
      expect(response.status).toBe(200)
    }
    const third = await RUNS_ROUTE.POST(
      authedPost(token, '/api/v1/virtual-office/runs', { subject: 'Over the cap', workflowId }),
      { params: Promise.resolve({}) } as never,
    ) as Response
    expect(third.status).toBe(409)
    expect((await third.json()).error).toContain('limit of 2 runs per 24h')
  })
})

describe('office desks — seating and arrangement persist', () => {
  test('assign seats an agent; unseat returns the desk to OPEN_SEAT without deleting it', async () => {
    const token = await signIn('owner', 'org-seat')
    const floor = await seedFloor(token)
    const desk01 = floor.desks.find((desk: Row) => desk.deskCode === 'DESK-01')

    const hireResponse = await AGENTS_ROUTE.POST(
      authedPost(token, '/api/v1/virtual-office/agents', { name: 'Riley', role: 'Front Desk Triage', model: 'gemini-3.5-flash-lite' }),
      { params: Promise.resolve({}) } as never,
    ) as Response
    expect(hireResponse.status).toBe(200)
    const agentId = (await hireResponse.json()).data.agent.id

    const seatResponse = await routeParams(
      authedPatch(token, `/api/v1/virtual-office/desks/${desk01.id}`, { action: 'assign', agentId }),
    ) as Response
    expect(seatResponse.status).toBe(200)
    const seated = (await seatResponse.json()).data.desk
    expect(seated.assignedAgentId).toBe(agentId)
    expect(seated.status).toBe('IDLE')

    const unseatResponse = await routeParams(
      authedPatch(token, `/api/v1/virtual-office/desks/${desk01.id}`, { action: 'unseat' }),
    ) as Response
    expect(unseatResponse.status).toBe(200)
    const unseated = (await unseatResponse.json()).data.desk
    expect(unseated.assignedAgentId).toBeNull()
    expect(unseated.status).toBe('OPEN_SEAT')
    // The desk is still on the floor — a persistent architectural entity.
    expect(tables.virtual_office_desks.find((row: Row) => row.id === desk01.id)).toBeTruthy()
    expect(tables.virtual_office_desk_events.some((row: Row) => row.event === 'agent_seated')).toBe(true)
    expect(tables.virtual_office_desk_events.some((row: Row) => row.event === 'agent_unseated')).toBe(true)
  })

  test('move persists coordinates; cross-room move follows the room department', async () => {
    const token = await signIn('owner', 'org-move')
    const floor = await seedFloor(token)
    const desk01 = floor.desks.find((desk: Row) => desk.deskCode === 'DESK-01')
    const commsRoom = floor.rooms.find((room: Row) => room.key === 'comms')

    const moveResponse = await routeParams(
      authedPatch(token, `/api/v1/virtual-office/desks/${desk01.id}`, { action: 'move', posX: 400, posY: 60 }),
    ) as Response
    expect(moveResponse.status).toBe(200)
    const moved = (await moveResponse.json()).data.desk
    expect(moved.posX).toBe(400)
    expect(moved.posY).toBe(60)

    const crossResponse = await routeParams(
      authedPatch(token, `/api/v1/virtual-office/desks/${desk01.id}`, { action: 'move', posX: 800, posY: 480, roomId: commsRoom.id }),
    ) as Response
    expect(crossResponse.status).toBe(200)
    const crossed = (await crossResponse.json()).data.desk
    expect(crossed.roomId).toBe(commsRoom.id)
    const commsDepartment = floor.departments.find((d: Row) => d.key === 'comms')
    expect(crossed.departmentId).toBe(commsDepartment.id)
    // Clamped inside the room bounds.
    expect(crossed.posX).toBeGreaterThanOrEqual(commsRoom.bounds.x)
    expect(crossed.posY).toBeLessThanOrEqual(commsRoom.bounds.y + commsRoom.bounds.height)
  })

  test('executive desk refuses agents and unseating (human authority)', async () => {
    const token = await signIn('owner', 'org-exec')
    const floor = await seedFloor(token)
    const desk05 = floor.desks.find((desk: Row) => desk.deskCode === 'DESK-05')
    const hireResponse = await AGENTS_ROUTE.POST(
      authedPost(token, '/api/v1/virtual-office/agents', { name: 'Bot Executive', role: 'Executive / Owner Desk' }),
      { params: Promise.resolve({}) } as never,
    ) as Response
    const agentId = (await hireResponse.json()).data.agent.id

    const seatResponse = await routeParams(
      authedPatch(token, `/api/v1/virtual-office/desks/${desk05.id}`, { action: 'assign', agentId }),
    ) as Response
    expect(seatResponse.status).toBe(403)

    const unseatResponse = await routeParams(
      authedPatch(token, `/api/v1/virtual-office/desks/${desk05.id}`, { action: 'unseat' }),
    ) as Response
    expect(unseatResponse.status).toBe(403)
  })
})
