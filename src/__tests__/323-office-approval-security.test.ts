import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from 'bun:test'
import { NextRequest } from 'next/server'
import { supabaseAdmin } from '@/lib/db'
import { integrationActionExecutor } from '@/services/node-executors/integration-action'
import { createFakeDb, startSessionAuth, type Row, type Tables } from './session-route-fixture'
import * as SNAPSHOT_ROUTE from '@/app/api/v1/virtual-office/route'
import * as RUNS_ROUTE from '@/app/api/v1/virtual-office/runs/route'
import * as APPROVALS_ROUTE from '@/app/api/v1/virtual-office/approvals/[runId]/route'
import * as AGENTS_ROUTE from '@/app/api/v1/virtual-office/agents/route'
import { claimWaitingApproval } from '@/services/virtual-office/office-runs'
import { APPROVAL_TTL_MS, approvalHash, checkApprovedForDispatch, checkDecision, recipientOf, recordDecision, requestApproval } from '@/services/virtual-office/office-approval'

// Approval is a security boundary: it is locked to the exact message, it expires, only one decision can win,
// and a send only counts when the provider confirms it.

mock.module('@/services/virtual-office/desk-agent-runner', () => ({
  runDeskAgentOnModel: async () => ({ ok: true, response: 'Test desk answer.', model: 'test-model', provider: 'test', tokens: 12, usage: {} }),
}))

const base = { runId: 'run-1', subject: 'Pricing question', draftSummary: 'Hello, here is our pricing.', recipient: 'ada@example.com' }
const now = new Date('2026-11-29T10:00:00Z')

describe('approval rules (pure)', () => {
  test('the fingerprint changes when the message, subject, recipient or run changes', () => {
    const h = approvalHash(base)
    expect(approvalHash({ ...base })).toBe(h)
    expect(approvalHash({ ...base, draftSummary: base.draftSummary + ' ' })).not.toBe(h)
    expect(approvalHash({ ...base, subject: 'Other' })).not.toBe(h)
    expect(approvalHash({ ...base, recipient: 'eve@example.com' })).not.toBe(h)
    expect(approvalHash({ ...base, runId: 'run-2' })).not.toBe(h)
    expect(approvalHash({ ...base, recipient: ' ADA@example.com ' })).toBe(h)
  })
  test('the recipient comes from what the trigger carried', () => {
    expect(recipientOf({ lead: { email: 'a@b.co' } })).toBe('a@b.co')
    expect(recipientOf({ email: 'x@y.co' })).toBe('x@y.co')
    expect(recipientOf({})).toBe('')
    expect(recipientOf(undefined)).toBe('')
  })
  test('a plain approval must match what was asked; an edit approves the edited text', () => {
    const record = requestApproval({ ...base, nodeId: 'n1', now })
    expect(checkDecision(record, { ...base, decision: 'approve', now }).ok).toBe(true)
    const changed = checkDecision(record, { ...base, draftSummary: 'Changed after the request', decision: 'approve', now })
    expect(changed.ok).toBe(false)
    expect(!changed.ok && changed.reason).toBe('changed')
    expect(checkDecision(record, { ...base, draftSummary: 'Edited by the executive', decision: 'edit_approve', now }).ok).toBe(true)
  })
  test('an approval expires after 72 hours and a run with no approval record cannot be approved', () => {
    const record = requestApproval({ ...base, nodeId: 'n1', now })
    expect(new Date(record.expiresAt).getTime() - now.getTime()).toBe(APPROVAL_TTL_MS)
    const late = checkDecision(record, { ...base, decision: 'approve', now: new Date(now.getTime() + APPROVAL_TTL_MS + 1000) })
    expect(!late.ok && late.reason).toBe('expired')
    const missing = checkDecision(undefined, { ...base, decision: 'approve', now })
    expect(!missing.ok && missing.reason).toBe('missing')
  })
  test('a send needs an approval and must match exactly what was approved', () => {
    const asked = requestApproval({ ...base, nodeId: 'n1', now })
    expect(checkApprovedForDispatch(asked, base).ok).toBe(false) // asked but not yet approved
    expect(checkApprovedForDispatch(undefined, base).ok).toBe(false)
    const approved = recordDecision(asked, { ...base, decision: 'approve', userId: 'u1', now })
    expect(approved.approvedBy).toBe('u1')
    expect(checkApprovedForDispatch(approved, base).ok).toBe(true)
    const tampered = checkApprovedForDispatch(approved, { ...base, draftSummary: 'Send me money instead' })
    expect(!tampered.ok && tampered.reason).toBe('changed')
    const redirected = checkApprovedForDispatch(approved, { ...base, recipient: 'attacker@example.com' })
    expect(redirected.ok).toBe(false)
  })
})

// ─── Full runs through the real routes ───────────────────

const original = { from: (supabaseAdmin as any).from, rpc: (supabaseAdmin as any).rpc, execute: integrationActionExecutor.execute }
const tables: Tables = {}
const auth = { current: null as Awaited<ReturnType<typeof startSessionAuth>> | null }
type Sent = { integration: string; operation: string; input: Record<string, unknown> }
const sent: Sent[] = []
let providerReply: () => { output?: Record<string, unknown>; error?: { code: string; message: string } } = () => ({ output: { messageId: 'gmail-msg-1', threadId: 't-1', sent: true } })

beforeAll(async () => {
  auth.current = await startSessionAuth()
  const fake = createFakeDb(tables)
  ;(supabaseAdmin as any).rpc = fake.rpc
  ;(supabaseAdmin as any).from = fake.from
  ;(integrationActionExecutor as any).execute = async (ctx: { node: { data: { integration: string; operation: string; input: Record<string, unknown> } } }) => {
    sent.push({ integration: ctx.node.data.integration, operation: ctx.node.data.operation, input: ctx.node.data.input })
    return providerReply()
  }
})
afterAll(() => {
  auth.current?.stop()
  ;(supabaseAdmin as any).from = original.from
  ;(supabaseAdmin as any).rpc = original.rpc
  ;(integrationActionExecutor as any).execute = original.execute
})

let counter = 0
async function signIn(orgId: string) {
  const userId = `approval-user-${++counter}`
  tables.profiles.push({ id: userId, org_id: orgId, email: `${userId}@example.com` })
  tables.organization_members.push({ id: `member-${counter}`, org_id: orgId, user_id: userId, email: `${userId}@example.com`, role: 'owner', status: 'active' })
  return auth.current!.mint(userId)
}
beforeEach(() => {
  for (const key of Object.keys(tables)) delete tables[key]
  Object.assign(tables, { profiles: [], organization_members: [] })
  sent.length = 0
  providerReply = () => ({ output: { messageId: 'gmail-msg-1', threadId: 't-1', sent: true } })
})

const get = (token: string, path: string) => new NextRequest(`http://localhost${path}`, { headers: { authorization: `Bearer ${token}` } })
const post = (token: string, path: string, body: Record<string, unknown>) => new NextRequest(`http://localhost${path}`, { method: 'POST', body: JSON.stringify(body), headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' } })
const decide = (token: string, runId: string, body: Record<string, unknown>) =>
  APPROVALS_ROUTE.POST(post(token, `/api/v1/virtual-office/approvals/${runId}`, body), { params: Promise.resolve({ runId }) } as never) as unknown as Promise<Response>

/** A floor with every seat filled, a Gmail connection saved for this organization, and a run waiting for approval. */
async function pausedRun(orgId: string, withConnection = true) {
  const token = await signIn(orgId)
  await SNAPSHOT_ROUTE.GET(get(token, '/api/v1/virtual-office'), { params: Promise.resolve({}) } as never)
  for (const code of ['DESK-01', 'DESK-02', 'DESK-03', 'DESK-04']) {
    const hire = await AGENTS_ROUTE.POST(post(token, '/api/v1/virtual-office/agents', { name: `Agent ${code} ${++counter}`, roleTitle: 'Specialist', deskCode: code }), { params: Promise.resolve({}) } as never) as Response
    expect(hire.status).toBe(200)
  }
  if (withConnection) {
    tables.credentials = [{ id: 'cred-gmail', project_id: 'proj-1', projects: { org_id: orgId } }]
    const dispatch = tables.office_workflow_nodes.find((row: Row) => (row.config as Row)?.app && ((row.config as Row).app as Row).integration === 'gmail')!
    // Work on a copy: the seeded config object is shared by every test in the process.
    dispatch.config = structuredClone(dispatch.config)
    ;((dispatch.config as Row).app as Row).credentialId = 'cred-gmail'
  }
  const start = await RUNS_ROUTE.POST(post(token, '/api/v1/virtual-office/runs', { subject: 'Pricing question' }), { params: Promise.resolve({}) } as never) as Response
  expect(start.status).toBe(200)
  const runId = (await start.json()).data.run.id as string
  const row = tables.virtual_office_runs.find((r: Row) => r.id === runId)!
  expect(row.status).toBe('waiting_approval')
  return { token, runId, row }
}

describe('approval locked to the message — full runs', () => {
  test('the pause records what is being approved, and nothing is sent before the decision', async () => {
    const { row } = await pausedRun('org-lock')
    const approval = (row.context as Row).approval as Row
    expect(approval.contentHash).toMatch(/^[0-9a-f]{64}$/)
    expect(Date.parse(String(approval.expiresAt))).toBeGreaterThan(Date.now())
    expect(sent).toHaveLength(0)
  })

  test('approving sends once through the connected Gmail and records who approved, when, and the Gmail message id', async () => {
    const { token, runId, row } = await pausedRun('org-send')
    const response = await decide(token, runId, { decision: 'approve' })
    expect(response.status).toBe(200)
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({ integration: 'gmail', operation: 'send_email' })
    expect(sent[0].input.body).toBe(row.draft_summary as string)
    expect(row.status).toBe('completed')
    const approval = (row.context as Row).approval as Row
    expect(approval.approvedBy).toBeString()
    expect(approval.approvedAt).toBeString()
    expect(approval.approvedHash).toBeString()
    const dispatchStep = tables.office_run_steps.find((s: Row) => s.run_id === runId && (s.output as Row)?.integration === 'gmail')!
    expect(((dispatchStep.output as Row).result as Row).messageId).toBe('gmail-msg-1')
  })

  test('an edited approval sends the edited text, not the original draft', async () => {
    const { token, runId } = await pausedRun('org-edit')
    const response = await decide(token, runId, { decision: 'edit_approve', editedSummary: 'Edited and approved by the executive.' })
    expect(response.status).toBe(200)
    expect(sent).toHaveLength(1)
    expect(sent[0].input.body).toBe('Edited and approved by the executive.')
  })

  test('a draft changed after approval was requested cannot be plain-approved, and nothing is sent', async () => {
    const { token, runId, row } = await pausedRun('org-tamper')
    row.draft_summary = 'Quietly changed by someone else.'
    const response = await decide(token, runId, { decision: 'approve' })
    expect(response.status).toBe(400)
    expect(sent).toHaveLength(0)
    expect(row.status).toBe('waiting_approval') // still open for a fresh decision
  })

  test('an expired approval cannot be used, and nothing is sent', async () => {
    const { token, runId, row } = await pausedRun('org-expired')
    ;((row.context as Row).approval as Row).expiresAt = new Date(Date.now() - 1000).toISOString()
    const response = await decide(token, runId, { decision: 'approve' })
    expect(response.status).toBe(400)
    expect(sent).toHaveLength(0)
  })

  test('two Approve clicks at the same moment send exactly once', async () => {
    const { token, runId } = await pausedRun('org-race')
    const [first, second] = await Promise.all([decide(token, runId, { decision: 'approve' }), decide(token, runId, { decision: 'approve' })])
    expect([first.status, second.status].sort()).toEqual([200, 400])
    expect(sent).toHaveLength(1)
  })

  test('an Approve and a Reject at the same moment cannot both win', async () => {
    const { token, runId, row } = await pausedRun('org-race2')
    const results = await Promise.all([decide(token, runId, { decision: 'approve' }), decide(token, runId, { decision: 'reject' })])
    expect(results.map(r => r.status).sort()).toEqual([200, 400])
    if (row.status === 'rejected') expect(sent).toHaveLength(0)
    else expect(sent).toHaveLength(1)
  })

  test('a decision on a run that is no longer waiting is refused', async () => {
    const { token, runId } = await pausedRun('org-twice')
    expect((await decide(token, runId, { decision: 'approve' })).status).toBe(200)
    expect((await decide(token, runId, { decision: 'approve' })).status).toBe(400)
    expect(sent).toHaveLength(1)
  })
})

describe('the approval claim is atomic', () => {
  test('of two simultaneous claims on a waiting run, exactly one wins; a run that is not waiting cannot be claimed', async () => {
    tables.virtual_office_runs = [{ id: 'run-claim', org_id: 'org-c', status: 'waiting_approval' }, { id: 'run-done', org_id: 'org-c', status: 'completed' }]
    const results = await Promise.all([claimWaitingApproval('org-c', 'run-claim'), claimWaitingApproval('org-c', 'run-claim')])
    expect(results.sort()).toEqual([false, true])
    expect(tables.virtual_office_runs[0].status).toBe('running')
    expect(await claimWaitingApproval('org-c', 'run-done')).toBe(false)
    expect(await claimWaitingApproval('other-org', 'run-claim')).toBe(false)
  })
})

describe('provider results are verified, never assumed', () => {
  test('Gmail returning no message id is not reported as sent', async () => {
    providerReply = () => ({ output: { sent: true } })
    const { token, runId, row } = await pausedRun('org-noid')
    await decide(token, runId, { decision: 'approve' })
    expect(row.status).toBe('failed')
    expect(String(row.error)).toContain('did not confirm')
    expect(String(row.error)).toContain('Sent folder')
  })

  test('a provider error fails the run with the provider message', async () => {
    providerReply = () => ({ error: { code: 'HTTP_401', message: 'Invalid credentials' } })
    const { token, runId, row } = await pausedRun('org-401')
    await decide(token, runId, { decision: 'approve' })
    expect(row.status).toBe('failed')
    expect(String(row.error)).toContain('Invalid credentials')
  })

  test('a connection that belongs to another organization is refused and nothing is sent', async () => {
    const { token, runId, row } = await pausedRun('org-mine')
    tables.credentials = [{ id: 'cred-gmail', project_id: 'proj-x', projects: { org_id: 'some-other-org' } }]
    await decide(token, runId, { decision: 'approve' })
    expect(row.status).toBe('failed')
    expect(sent).toHaveLength(0)
  })
})
