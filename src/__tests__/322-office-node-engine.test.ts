import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { NextRequest } from 'next/server'
import { supabaseAdmin } from '@/lib/db'
import { createFakeDb, startSessionAuth, type Row, type Tables } from './session-route-fixture'
import * as SNAPSHOT_ROUTE from '@/app/api/v1/virtual-office/route'
import * as RUNS_ROUTE from '@/app/api/v1/virtual-office/runs/route'
import * as APPROVALS_ROUTE from '@/app/api/v1/virtual-office/approvals/[runId]/route'
import * as AGENTS_ROUTE from '@/app/api/v1/virtual-office/agents/route'
import * as NODES_ROUTE from '@/app/api/v1/virtual-office/nodes/route'
import * as NODE_DETAIL_ROUTE from '@/app/api/v1/virtual-office/nodes/[nodeId]/route'
import * as CONNECTIONS_ROUTE from '@/app/api/v1/virtual-office/connections/route'
import * as CONNECTION_DETAIL_ROUTE from '@/app/api/v1/virtual-office/connections/[connectionId]/route'
import * as DESK_ROUTE from '@/app/api/v1/virtual-office/desks/[deskId]/route'
import * as DESKS_ROUTE from '@/app/api/v1/virtual-office/desks/route'
import * as STEPS_ROUTE from '@/app/api/v1/virtual-office/steps/route'
import * as INTAKE_ROUTE from '@/app/api/webhooks/office/intake/[token]/route'
import { OFFICE_SAMPLE_WEBHOOK_PAYLOAD } from '@/lib/office-types'

// Desk agents call a real model in production. These tests walk the graph, so
// the model call is replaced with a fixed answer (no network, key or budget).
mock.module('@/services/virtual-office/desk-agent-runner', () => ({
  runDeskAgentOnModel: async () => ({ ok: true, response: 'Test desk answer.', model: 'test-model', provider: 'test', tokens: 12, usage: {} }),
}))

// The node engine: the Office Node Studio graph (typed nodes + directed
// connections persisted in 0186 tables), graph runs that walk the nodes and
// write a RunStepTrace, the executive resume after a human_approval pause,
// and the office intake webhook (Send Sample Webhook → lead.submitted →
// Trigger → Agent → HTTP → Agent → Human Approval → Action).

const ROOT = process.cwd()
function read(path: string): string {
  return readFileSync(join(ROOT, path), 'utf8')
}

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
async function signIn(role: 'owner' | 'admin' | 'member' = 'owner', orgId = 'org-graph') {
  const userId = `node-engine-user-${++counter}`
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
function authedDelete(token: string, path: string) {
  return new NextRequest(`http://localhost${path}`, {
    method: 'DELETE',
    headers: { authorization: `Bearer ${token}` },
  })
}

async function routeParams(req: NextRequest): Promise<Response> {
  const url = new URL(req.url)
  const nodeMatch = /\/nodes\/([^/]+)$/.exec(url.pathname)
  const connectionMatch = /\/connections\/([^/]+)$/.exec(url.pathname)
  const runMatch = /\/approvals\/([^/]+)$/.exec(url.pathname)
  if (nodeMatch) {
    const method = req.method as 'PATCH' | 'DELETE'
    return (NODE_DETAIL_ROUTE as unknown as Record<string, (req: NextRequest, ctx: unknown) => Promise<Response>>)[method](req, { params: Promise.resolve({ nodeId: nodeMatch[1] }) } as never)
  }
  if (connectionMatch) {
    return CONNECTION_DETAIL_ROUTE.DELETE(req, { params: Promise.resolve({ connectionId: connectionMatch[1] }) } as never)
  }
  if (runMatch) {
    return APPROVALS_ROUTE.POST(req, { params: Promise.resolve({ runId: runMatch[1] }) } as never)
  }
  return Promise.reject(new Error('no route matched ' + url.pathname))
}

async function seedFloor(token: string) {
  const response = await SNAPSHOT_ROUTE.GET(authedGet(token, '/api/v1/virtual-office'), { params: Promise.resolve({}) } as never) as Response
  expect(response.status).toBe(200)
  return (await response.json()).data
}

async function hireIntoEverySeat(token: string) {
  const codes = ['DESK-01', 'DESK-02', 'DESK-03', 'DESK-04']
  for (const code of codes) {
    const response = await AGENTS_ROUTE.POST(
      authedPost(token, '/api/v1/virtual-office/agents', { name: `Agent for ${code} ${++counter}`, roleTitle: 'Specialist', deskCode: code }),
      { params: Promise.resolve({}) } as never,
    ) as Response
    expect(response.status).toBe(200)
  }
}

async function startGraphRun(token: string, subject: string): Promise<{ runId: string }> {
  const response = await RUNS_ROUTE.POST(
    authedPost(token, '/api/v1/virtual-office/runs', { subject }),
    { params: Promise.resolve({}) } as never,
  ) as Response
  expect(response.status).toBe(200)
  const body = (await response.json()).data
  return { runId: body.run.id }
}

// ─── Spec contract (types + migration + graph wiring) ────

describe('office node engine — spec contract', () => {
  test('office-types carry the exact spec interfaces', () => {
    const types = read('src/lib/office-types.ts')
    expect(types).toContain('export type OfficeViewMode')
    expect(types).toContain("export type DeskRoleSlot =")
    expect(types).toContain("'FRONT_DESK_TRIAGE'")
    expect(types).toContain("'HUMAN_AUTHORITY'")
    expect(types).toContain('export interface AIEmployee {')
    expect(types).toContain('roleTitle: string')
    expect(types).toContain('allowedTools: string[]')
    expect(types).toContain('approvalRequiredTools: string[]')
    expect(types).toContain('export type WorkflowNodeType')
    expect(types).toContain('export type ActionKind')
    expect(types).toContain('export interface TriggerWebhookConfig {')
    expect(types).toContain('export interface HttpNodeConfig {')
    expect(types).toContain('export interface AgentNodeConfig {')
    expect(types).toContain('export interface ActionNodeConfig {')
    expect(types).toContain('export interface OfficeWorkflowNode {')
    expect(types).toContain('export interface OfficeNodeConnection {')
    expect(types).toContain('export interface RunStepTrace {')
    expect(types).toContain("'lead.submitted'")
  })

  test('migration 0186 adds role slots, the tier rename, the approval matrix and the engine tables', () => {
    const migration = read('supabase/migrations/0186_office_node_engine.sql')
    expect(migration).toContain('add column if not exists role_slot text')
    expect(migration).toContain("when 'DESK-01' then 'FRONT_DESK_TRIAGE'")
    expect(migration).toContain("when 'DESK-05' then 'EXECUTIVE_APPROVAL'")
    expect(migration).toContain("set autonomy_tier = 'HUMAN_AUTHORITY'")
    expect(migration).toContain("check (autonomy_tier in ('AUTO', 'SUPERVISED', 'HUMAN_AUTHORITY'))")
    expect(migration).toContain('add column if not exists approval_required_tools jsonb')
    expect(migration).toContain('create table if not exists public.office_workflow_nodes')
    expect(migration).toContain('create table if not exists public.office_node_connections')
    expect(migration).toContain('create table if not exists public.office_run_steps')
    expect(migration).toContain("check (status in ('PENDING', 'RUNNING', 'PAUSED_APPROVAL', 'COMPLETED', 'FAILED'))")
    expect(migration).toContain('alter publication supabase_realtime add table public.office_workflow_nodes')
    expect(migration).toContain('grant select on public.office_workflow_nodes')
  })

  test('the seeded graph is the spec pipeline: trigger → agents → built-in enrichment → approval → Gmail dispatch', () => {
    const engine = read('src/services/virtual-office/office-node-engine.ts')
    expect(engine).toContain("label: 'Trigger Webhook — Office Intake'")
    expect(engine).toContain("label: 'Agent — Front Desk Triage'")
    expect(engine).toContain("label: 'Agent — Lead & Ops Researcher'")
    expect(engine).toContain("label: 'Action — Enrich lead context'")
    expect(engine).toContain("label: 'Agent — Content & Draft Specialist'")
    expect(engine).toContain("label: 'Action — Human Approval (Executive)'")
    expect(engine).toContain("label: 'Action — Dispatch approved reply via Gmail'")
    expect(engine).toContain("integration: 'gmail'")
    expect(engine).toContain("operation: 'send_email'")
    expect(engine).toContain("to: '{{trigger.lead.email}}'")
    expect(engine).toContain("body: '{{draftSummary}}'")
    expect(engine).toContain('triggerData: ctx.trigger')
    expect(engine).toContain('HTTP node is not configured:')
    expect(engine).toContain("out.actionKind === 'transform_data'")
    expect(engine).toContain("'Lead context enrichment'")
    expect(engine).toContain("deskCode: 'DESK-01'")
    expect(engine).toContain("deskCode: 'DESK-02'")
    expect(engine).toContain("deskCode: 'DESK-03'")
    // Desk agents run on a real model (see 331); the scripted stages are gone from the graph path.
    expect(engine).toContain('runDeskAgentOnModel')
    expect(engine).toContain('runDispatchStage')
    // The resume continues PAST the paused node.
    expect(engine).toContain('visited: toolGate ? new Set() : new Set([pausedNodeId])')
    // The intake receiver resolves the org by the trigger endpointPath.
    expect(engine).toContain('handleOfficeIntake')
  })

  test('the office graph is reachable from the snapshot, runs, approvals and its own routes', () => {
    expect(read('src/app/api/v1/virtual-office/route.ts')).toContain('ensureOfficeGraph')
    expect(read('src/app/api/v1/virtual-office/runs/route.ts')).toContain('executeOfficeGraphRun')
    expect(read('src/app/api/v1/virtual-office/approvals/[runId]/route.ts')).toContain('resumeOfficeGraphRun')
    for (const route of [
      'src/app/api/v1/virtual-office/nodes/route.ts',
      'src/app/api/v1/virtual-office/nodes/[nodeId]/route.ts',
      'src/app/api/v1/virtual-office/connections/route.ts',
      'src/app/api/v1/virtual-office/connections/[connectionId]/route.ts',
      'src/app/api/v1/virtual-office/steps/route.ts',
      'src/app/api/v1/virtual-office/webhooks/intake/route.ts',
      'src/app/api/webhooks/office/intake/[token]/route.ts',
    ]) {
      expect(read(route).length).toBeGreaterThan(0)
    }
  })
})

// ─── Route-level behaviour (real handlers + fake DB) ─────

describe('office node engine — graph runs and traces', () => {
  test('the default graph seeds on snapshot; a run walks it and pauses with a step trace', async () => {
    const token = await signIn('owner', 'org-walk')
    const snapshot = await seedFloor(token)
    expect(snapshot.nodes.length).toBe(7)
    expect(snapshot.connections.length).toBe(6)
    expect(snapshot.nodes[0].type).toBe('trigger_webhook')
    expect(snapshot.nodes[1].deskId).toBe('DESK-01')
    const triggerNode = snapshot.nodes[0]
    const config = triggerNode.config as Record<string, unknown>
    expect(String(config.endpointPath)).toMatch(/^\/api\/webhooks\/office\/intake\/[A-Za-z0-9_-]{16,}$/)
    expect((config.samplePayload as Record<string, unknown>).event).toBe('lead.submitted')

    await hireIntoEverySeat(token)
    const { runId } = await startGraphRun(token, 'Graph walk test')
    const runRow = tables.virtual_office_runs.find((row: Row) => row.id === runId)!
    expect(runRow.status).toBe('waiting_approval')
    expect(runRow.current_stage).toBe('approval')

    const steps = tables.office_run_steps.filter((row: Row) => row.run_id === runId)
    const statuses = steps.map((row: Row) => row.status)
    expect(statuses).toContain('PAUSED_APPROVAL')
    expect(statuses[statuses.length - 1]).toBe('PAUSED_APPROVAL')
    const enrichmentStep = steps.find((row: Row) => row.node_type === 'action' && (row.output as Row)?.actionKind === 'transform_data')
    expect(enrichmentStep).toBeTruthy()
    expect(((enrichmentStep as Row).output as Row).transformed).toMatchObject({
      leadName: 'Dana Whitfield',
      leadEmail: 'dana@northwind-logistics.com',
      leadCompany: 'Northwind Logistics',
      leadSource: 'website_contact_form',
    })
    const desk04 = tables.virtual_office_desks.find((row: Row) => row.desk_code === 'DESK-04')!
    expect(desk04.status).toBe('WAITING_APPROVAL')
  })

  test('Send Sample Webhook: intake endpoint accepts lead.submitted and starts a webhook run', async () => {
    const token = await signIn('owner', 'org-sample')
    await seedFloor(token)
    await hireIntoEverySeat(token)
    const before = tables.virtual_office_runs?.length ?? 0
    const response = await INTAKE_ROUTE.POST(
      new NextRequest(`http://localhost${String((tables.office_workflow_nodes.find((n: Row) => n.type === 'trigger_webhook')!.config as Row).endpointPath)}`, {
        method: 'POST',
        body: JSON.stringify(OFFICE_SAMPLE_WEBHOOK_PAYLOAD),
        headers: { 'content-type': 'application/json' },
      }),
    )
    expect(response.status).toBe(200)
    const body = (await response.json()).data
    expect(body.accepted).toBe(true)
    expect(tables.virtual_office_runs.length).toBe(before + 1)
    const runRow = tables.virtual_office_runs[tables.virtual_office_runs.length - 1]
    expect(runRow.trigger_kind).toBe('webhook')
    expect(runRow.started_by).toBeNull() // webhook runs have no authenticated user UUID
    expect(String(runRow.subject)).toContain('Northwind Logistics')
    expect(tables.office_run_steps.filter((row: Row) => row.run_id === runRow.id).length).toBeGreaterThan(3)
  })

  test('approval resumes into Gmail dispatch and safely blocks when no Gmail connection exists; reject cancels', async () => {
    const token = await signIn('owner', 'org-resume')
    await seedFloor(token)
    await hireIntoEverySeat(token)
    const { runId } = await startGraphRun(token, 'Resume test')
    const approve = await routeParams(
      authedPost(token, `/api/v1/virtual-office/approvals/${runId}`, { decision: 'approve' }),
    ) as Response
    expect(approve.status).toBe(200)
    const runRow = tables.virtual_office_runs.find((row: Row) => row.id === runId)!
    expect(runRow.status).toBe('failed')
    expect(String(runRow.error)).toContain('no saved connection')
    // Approval completed, then the real Gmail dispatch step failed closed because no account is connected.
    const steps = tables.office_run_steps.filter((row: Row) => row.run_id === runId)
    expect(steps.some((row: Row) => row.status === 'COMPLETED' && (row.output as Row)?.actionKind === 'human_approval')).toBe(true)
    const dispatchStep = steps.find((row: Row) => row.status === 'FAILED')
    expect(dispatchStep).toBeTruthy()
    expect(String((dispatchStep as Row).error)).toContain('no saved connection')

    // Reject path on a fresh run.
    const { runId: rejectRunId } = await startGraphRun(token, 'Reject test')
    const reject = await routeParams(
      authedPost(token, `/api/v1/virtual-office/approvals/${rejectRunId}`, { decision: 'reject' }),
    ) as Response
    expect(reject.status).toBe(200)
    const rejectedRow = tables.virtual_office_runs.find((row: Row) => row.id === rejectRunId)!
    expect(rejectedRow.status).toBe('rejected')
    const desk04 = tables.virtual_office_desks.find((row: Row) => row.desk_code === 'DESK-04')!
    expect(desk04.status).toBe('IDLE')
  })

  test('steps are queryable per run and per desk (Desk Inspector logs)', async () => {
    const token = await signIn('owner', 'org-steps')
    await seedFloor(token)
    await hireIntoEverySeat(token)
    const { runId } = await startGraphRun(token, 'Steps query test')
    const runStepsResponse = await STEPS_ROUTE.GET(authedGet(token, `/api/v1/virtual-office/steps?runId=${runId}`), { params: Promise.resolve({}) } as never) as Response
    expect(runStepsResponse.status).toBe(200)
    const runSteps = (await runStepsResponse.json()).data.steps
    expect(runSteps.length).toBeGreaterThan(3)
    expect(runSteps[0].nodeType).toBe('trigger_webhook')

    const deskStepsResponse = await STEPS_ROUTE.GET(authedGet(token, '/api/v1/virtual-office/steps?deskCode=DESK-02'), { params: Promise.resolve({}) } as never) as Response
    expect(deskStepsResponse.status).toBe(200)
    const deskSteps = (await deskStepsResponse.json()).data.steps
    expect(deskSteps.length).toBeGreaterThan(0)
    expect(deskSteps.every((step: Record<string, unknown>) => step.deskId === 'DESK-02')).toBe(true)
  })
})

describe('office node engine — graph mutations (Office Node Studio)', () => {
  test('nodes: create, configure, delete; unknown desk codes are rejected', async () => {
    const token = await signIn('owner', 'org-nodes')
    await seedFloor(token)

    const created = await NODES_ROUTE.POST(
      authedPost(token, '/api/v1/virtual-office/nodes', { type: 'agent', label: 'Agent — Extra Ops', deskCode: 'DESK-02', config: { deskId: 'DESK-02', agentId: null, useSharedMemory: true, maxTurns: 3 } }),
      { params: Promise.resolve({}) } as never,
    ) as Response
    expect(created.status).toBe(200)
    const node = (await created.json()).data.node
    expect(node.deskId).toBe('DESK-02')

    const unknownDesk = await NODES_ROUTE.POST(
      authedPost(token, '/api/v1/virtual-office/nodes', { type: 'agent', deskCode: 'DESK-99', config: { deskId: 'DESK-99', agentId: null, useSharedMemory: true, maxTurns: 3 } }),
      { params: Promise.resolve({}) } as never,
    ) as Response
    expect(unknownDesk.status).toBe(400)

    // HTTP node: create, then reconfigure method/url/timeout/retries.
    const httpCreated = await NODES_ROUTE.POST(
      authedPost(token, '/api/v1/virtual-office/nodes', { type: 'http', label: 'HTTP — Extra', config: { method: 'POST', url: '', headers: {}, timeoutMs: 10000, maxRetries: 2 } }),
      { params: Promise.resolve({}) } as never,
    ) as Response
    expect(httpCreated.status).toBe(200)
    const httpNode = (await httpCreated.json()).data.node

    const patched = await routeParams(
      authedPatch(token, `/api/v1/virtual-office/nodes/${httpNode.id}`, { config: { method: 'GET', url: 'https://example.com/health', headers: {}, timeoutMs: 5000, maxRetries: 1 }, label: 'HTTP — Health check' }),
    ) as Response
    expect(patched.status).toBe(200)
    const patchedNode = (await patched.json()).data.node
    expect(patchedNode.label).toBe('HTTP — Health check')
    expect((patchedNode.config as Record<string, unknown>).url).toBe('https://example.com/health')

    const deleted = await routeParams(authedDelete(token, `/api/v1/virtual-office/nodes/${httpNode.id}`)) as Response
    expect(deleted.status).toBe(200)
    expect(tables.office_workflow_nodes.some((row: Row) => row.id === httpNode.id)).toBe(false)
  })

  test('connections: connect, dedupe, self-loop guard, delete', async () => {
    const token = await signIn('owner', 'org-edges')
    const snapshot = await seedFloor(token)
    const [a, b] = [snapshot.nodes[0].id, snapshot.nodes[2].id]

    const created = await CONNECTIONS_ROUTE.POST(
      authedPost(token, '/api/v1/virtual-office/connections', { sourceNodeId: a, targetNodeId: b }),
      { params: Promise.resolve({}) } as never,
    ) as Response
    expect(created.status).toBe(200)
    const connection = (await created.json()).data.connection
    expect(connection.sourceNodeId).toBe(a)
    expect(connection.targetDeskId).toBe('DESK-02')

    const duplicate = await CONNECTIONS_ROUTE.POST(
      authedPost(token, '/api/v1/virtual-office/connections', { sourceNodeId: a, targetNodeId: b }),
      { params: Promise.resolve({}) } as never,
    ) as Response
    expect(duplicate.status).toBe(409)

    const selfLoop = await CONNECTIONS_ROUTE.POST(
      authedPost(token, '/api/v1/virtual-office/connections', { sourceNodeId: a, targetNodeId: a }),
      { params: Promise.resolve({}) } as never,
    ) as Response
    expect(selfLoop.status).toBe(400)

    const removed = await routeParams(authedDelete(token, `/api/v1/virtual-office/connections/${connection.id}`)) as Response
    expect(removed.status).toBe(200)
    expect(tables.office_node_connections.some((row: Row) => row.id === connection.id)).toBe(false)
  })
})

describe('office node engine — a team bigger than five desks', () => {
  test('an extra desk can be built, staffed, and used by an agent step in a real run', async () => {
    const token = await signIn('owner', 'org-big-team')
    await seedFloor(token)
    await hireIntoEverySeat(token)
    const room = tables.virtual_office_rooms[0] as Row
    const built = await DESKS_ROUTE.POST(
      authedPost(token, '/api/v1/virtual-office/desks', { roleTitle: 'Billing Specialist', roomId: room.id }),
      { params: Promise.resolve({}) } as never,
    ) as Response
    expect(built.status).toBe(200)
    const deskCode = (await built.json()).data.desk.deskCode as string
    expect(deskCode).toBe('DESK-06')
    const hired = await AGENTS_ROUTE.POST(
      authedPost(token, '/api/v1/virtual-office/agents', { name: 'Billing Bot', roleTitle: 'Billing', deskCode }),
      { params: Promise.resolve({}) } as never,
    ) as Response
    expect(hired.status).toBe(200)

    const snapshot = await seedFloor(token)
    const node = await NODES_ROUTE.POST(
      authedPost(token, '/api/v1/virtual-office/nodes', { type: 'agent', label: 'Agent — Billing', deskCode, config: { deskId: deskCode, agentId: null, useSharedMemory: true, maxTurns: 3 } }),
      { params: Promise.resolve({}) } as never,
    ) as Response
    expect(node.status).toBe(200)
    const nodeId = (await node.json()).data.node.id as string
    const link = await CONNECTIONS_ROUTE.POST(
      authedPost(token, '/api/v1/virtual-office/connections', { sourceNodeId: snapshot.nodes[0].id, targetNodeId: nodeId }),
      { params: Promise.resolve({}) } as never,
    ) as Response
    expect(link.status).toBe(200)

    const { runId } = await startGraphRun(token, 'Extra desk run')
    const step = tables.office_run_steps.find((row: Row) => row.run_id === runId && row.node_id === nodeId) as Row | undefined
    expect(step?.status).toBe('COMPLETED')
    expect(String((step?.output as Row).agentName)).toBe('Billing Bot')
  })

  test('an extra desk with nobody seated stops the run before it starts', async () => {
    const token = await signIn('owner', 'org-empty-desk')
    await seedFloor(token)
    await hireIntoEverySeat(token)
    const room = tables.virtual_office_rooms[0] as Row
    await DESKS_ROUTE.POST(authedPost(token, '/api/v1/virtual-office/desks', { roleTitle: 'Legal', roomId: room.id }), { params: Promise.resolve({}) } as never)
    await NODES_ROUTE.POST(
      authedPost(token, '/api/v1/virtual-office/nodes', { type: 'agent', deskCode: 'DESK-06', config: { deskId: 'DESK-06', agentId: null, useSharedMemory: true, maxTurns: 3 } }),
      { params: Promise.resolve({}) } as never,
    )
    const response = await RUNS_ROUTE.POST(authedPost(token, '/api/v1/virtual-office/runs', { subject: 'x' }), { params: Promise.resolve({}) } as never) as Response
    expect(response.status).toBe(409)
  })
})

describe('office desks — rename and remove', () => {
  async function setup(orgId: string) {
    const token = await signIn('owner', orgId)
    await seedFloor(token)
    await hireIntoEverySeat(token)
    const room = tables.virtual_office_rooms[0] as Row
    const built = await DESKS_ROUTE.POST(
      authedPost(token, '/api/v1/virtual-office/desks', { roleTitle: 'Legal', roomId: room.id }),
      { params: Promise.resolve({}) } as never,
    ) as Response
    const extra = (await built.json()).data.desk as Row
    return { token, extra }
  }
  const patchDesk = (token: string, deskId: string, body: Record<string, unknown>) =>
    DESK_ROUTE.PATCH(authedPatch(token, `/api/v1/virtual-office/desks/${deskId}`, body), { params: Promise.resolve({ deskId }) } as never) as Promise<Response>

  test('a desk can be renamed, including a pre-built one', async () => {
    const { token, extra } = await setup('org-rename')
    const response = await patchDesk(token, String(extra.id), { action: 'rename', roleTitle: '  Legal   Counsel ' })
    expect(response.status).toBe(200)
    expect((tables.virtual_office_desks.find((row: Row) => row.id === extra.id) as Row).role_title).toBe('Legal Counsel')
    expect((await patchDesk(token, String(extra.id), { action: 'rename', roleTitle: '   ' })).status).toBe(400)
    const first = tables.virtual_office_desks.find((row: Row) => row.desk_code === 'DESK-01') as Row
    expect((await patchDesk(token, String(first.id), { action: 'rename', roleTitle: 'Front Door' })).status).toBe(200)
  })

  test('an added, empty, unused desk can be removed', async () => {
    const { token, extra } = await setup('org-remove')
    const response = await patchDesk(token, String(extra.id), { action: 'remove' })
    expect(response.status).toBe(200)
    expect(tables.virtual_office_desks.some((row: Row) => row.id === extra.id)).toBe(false)
  })

  test('the pre-built five cannot be removed', async () => {
    const { token } = await setup('org-remove-prebuilt')
    const first = tables.virtual_office_desks.find((row: Row) => row.desk_code === 'DESK-01') as Row
    expect((await patchDesk(token, String(first.id), { action: 'remove' })).status).toBe(403)
    expect(tables.virtual_office_desks.some((row: Row) => row.id === first.id)).toBe(true)
  })

  test('a desk with someone seated, or a step pointing at it, is refused with the reason', async () => {
    const { token, extra } = await setup('org-remove-busy')
    const node = await NODES_ROUTE.POST(
      authedPost(token, '/api/v1/virtual-office/nodes', { type: 'agent', label: 'Agent — Legal', deskCode: extra.deskCode, config: { deskId: extra.deskCode, agentId: null, useSharedMemory: true, maxTurns: 3 } }),
      { params: Promise.resolve({}) } as never,
    ) as Response
    expect(node.status).toBe(200)
    const used = await patchDesk(token, String(extra.id), { action: 'remove' })
    expect(used.status).toBe(409)
    expect(JSON.stringify(await used.json())).toContain('Agent — Legal')

    const nodeId = (await node.json()).data.node.id as string
    tables.office_workflow_nodes = tables.office_workflow_nodes.filter((row: Row) => row.id !== nodeId)
    ;(tables.virtual_office_desks.find((row: Row) => row.id === extra.id) as Row).assigned_agent_id = 'someone'
    expect((await patchDesk(token, String(extra.id), { action: 'remove' })).status).toBe(409)
  })
})
