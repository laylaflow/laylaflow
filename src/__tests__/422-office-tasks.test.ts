import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { supabaseAdmin } from '@/lib/db'
import { createFakeDb, type Tables } from './session-route-fixture'
import { ACTION_TARGET, canTransition, checkArtifact, checkDueAt, countTasks, isOverdue, statusFromRun, TASK_STATUSES, TASK_TRANSITIONS } from '@/services/virtual-office/office-task-rules'
import { assignTask, attachArtifact, createTask, editTask, escalateTask, getTask, linkRun, listTasks, OfficeTaskError, transitionTask } from '@/services/virtual-office/office-tasks'

const original = { from: (supabaseAdmin as any).from, rpc: (supabaseAdmin as any).rpc }
const tables: Tables = {}
beforeAll(() => { const fake = createFakeDb(tables); (supabaseAdmin as any).from = fake.from; (supabaseAdmin as any).rpc = fake.rpc })
afterAll(() => { (supabaseAdmin as any).from = original.from; (supabaseAdmin as any).rpc = original.rpc })
beforeEach(() => {
  for (const k of Object.keys(tables)) delete tables[k]
  Object.assign(tables, {
    virtual_office_tasks: [], virtual_office_task_events: [],
    virtual_office_agents: [
      { id: 'ag-1', org_id: 'org-a', name: 'Ada', status: 'ACTIVE' },
      { id: 'ag-2', org_id: 'org-a', name: 'Bo', status: 'ACTIVE' },
      { id: 'ag-off', org_id: 'org-a', name: 'Gone', status: 'OFFBOARDED' },
      { id: 'ag-other', org_id: 'org-b', name: 'Other', status: 'ACTIVE' },
    ],
    virtual_office_runs: [
      { id: 'run-a', org_id: 'org-a', status: 'running', current_stage: 'draft', error: '', workflow_name: 'Refunds', draft_summary: '' },
      { id: 'run-b', org_id: 'org-b', status: 'running', current_stage: 'draft', error: '', workflow_name: 'Theirs', draft_summary: '' },
    ],
  })
})
const fail = async (p: Promise<unknown>, status?: number) => { try { await p } catch (e) { expect(e).toBeInstanceOf(OfficeTaskError); if (status) expect((e as OfficeTaskError).status as number).toBe(status); return } throw new Error('expected a failure') }
const events = () => (tables.virtual_office_task_events as any[]).map(e => e.kind)
const make = (extra: Record<string, unknown> = {}) => createTask('org-a', 'u1', { title: 'Reconcile invoices', acceptanceCriteria: 'All invoices match', assigneeAgentId: 'ag-1', ...extra })

describe('task rules', () => {
  test('every status has a transition entry and terminal statuses are dead ends', () => {
    for (const s of TASK_STATUSES) expect(TASK_TRANSITIONS[s]).toBeDefined()
    expect(TASK_TRANSITIONS.completed).toEqual([]); expect(TASK_TRANSITIONS.cancelled).toEqual([])
    for (const target of Object.values(ACTION_TARGET)) expect(TASK_STATUSES).toContain(target)
    expect(canTransition('failed', 'todo')).toBe(true); expect(canTransition('completed', 'in_progress')).toBe(false)
  })
  test('artifacts: text, https links and run references only', () => {
    expect(checkArtifact({ kind: 'text', name: 'Notes', content: 'hi' }).ok).toBe(true)
    expect(checkArtifact({ kind: 'link', name: 'Doc', url: 'https://example.com/a' }).ok).toBe(true)
    for (const url of ['http://example.com', 'javascript:alert(1)', 'https://user:pw@example.com', 'not a url']) expect(checkArtifact({ kind: 'link', name: 'x', url }).ok).toBe(false)
    expect(checkArtifact({ kind: 'run_output', name: 'out', runId: '../x' }).ok).toBe(false)
    expect(checkArtifact({ kind: 'exe', name: 'x' }).ok).toBe(false)
  })
  test('deadlines must be real, not past and not absurdly far', () => {
    const now = Date.parse('2027-01-01T00:00:00Z')
    expect(checkDueAt('2027-02-01T00:00:00Z', now).ok).toBe(true)
    expect(checkDueAt('2026-01-01T00:00:00Z', now).ok).toBe(false)
    expect(checkDueAt('nope', now).ok).toBe(false)
    expect(checkDueAt('2040-01-01T00:00:00Z', now).ok).toBe(false)
  })
  test('a run moves its task, but never overrides a human decision', () => {
    expect(statusFromRun('todo', 'running')).toBe('in_progress')
    expect(statusFromRun('in_progress', 'waiting_approval')).toBe('awaiting_approval')
    expect(statusFromRun('awaiting_approval', 'completed')).toBe('completed')
    expect(statusFromRun('accepted', 'failed')).toBe('failed')
    expect(statusFromRun('in_progress', 'rejected')).toBe('failed')
    for (const held of ['blocked', 'cancelled', 'completed', 'failed'] as const) expect(statusFromRun(held, 'running')).toBeNull()
  })
  test('overdue and board counts', () => {
    const now = Date.parse('2027-01-10T00:00:00Z')
    expect(isOverdue('in_progress', '2027-01-01T00:00:00Z', now)).toBe(true)
    expect(isOverdue('completed', '2027-01-01T00:00:00Z', now)).toBe(false)
    expect(countTasks([{ status: 'blocked', dueAt: null, escalatedAt: 'x' }, { status: 'todo', dueAt: '2027-01-01T00:00:00Z', escalatedAt: null }, { status: 'completed', dueAt: null, escalatedAt: 'x' }], now))
      .toEqual({ active: 2, blocked: 1, awaiting_approval: 0, completed: 1, failed: 0, overdue: 1, escalated: 1 })
  })
})

describe('task lifecycle', () => {
  test('create, accept, start, request approval, complete, with a history row for each step', async () => {
    const t = await make()
    expect(t).toMatchObject({ status: 'todo', assigneeName: 'Ada', priority: 'normal' })
    for (const a of ['accept', 'start', 'request_approval'] as const) await transitionTask('org-a', 'u1', t.id, a)
    await fail(transitionTask('org-a', 'u1', t.id, 'complete'), 400) // needs a summary
    const done = await transitionTask('org-a', 'u1', t.id, 'complete', { resultSummary: 'All 42 invoices matched' })
    expect(done).toMatchObject({ status: 'completed', resultSummary: 'All 42 invoices matched' })
    expect(done.completedAt).not.toBeNull()
    expect(events()).toEqual(['created', 'accept', 'start', 'request_approval', 'complete'])
  })
  test('illegal moves are refused and change nothing', async () => {
    const t = await make()
    await fail(transitionTask('org-a', 'u1', t.id, 'complete', { resultSummary: 'x' }), 409)
    await fail(transitionTask('org-a', 'u1', t.id, 'request_approval'), 409)
    expect((await getTask('org-a', t.id)).task.status).toBe('todo')
  })
  test('blocking and failing need a reason; unblocking clears it; failed tasks can be retried', async () => {
    const t = await make()
    await transitionTask('org-a', 'u1', t.id, 'start')
    await fail(transitionTask('org-a', 'u1', t.id, 'block'), 400)
    const blocked = await transitionTask('org-a', 'u1', t.id, 'block', { reason: 'Waiting for bank export' })
    expect(blocked.blockedReason).toBe('Waiting for bank export')
    expect((await transitionTask('org-a', 'u1', t.id, 'unblock')).blockedReason).toBe('')
    await transitionTask('org-a', 'u1', t.id, 'fail', { reason: 'Export never came' })
    expect((await transitionTask('org-a', 'u1', t.id, 'retry')).status).toBe('todo')
  })
  test('a task with nobody assigned cannot be accepted or started', async () => {
    const t = await make({ assigneeAgentId: undefined })
    await fail(transitionTask('org-a', 'u1', t.id, 'start'), 400)
  })
  test('two people acting at the same moment: exactly one wins, the other gets a conflict', async () => {
    const t = await make()
    const results = await Promise.allSettled([transitionTask('org-a', 'u1', t.id, 'accept'), transitionTask('org-a', 'u2', t.id, 'cancel', { reason: 'no longer needed' })])
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1)
    const rejected = results.find(r => r.status === 'rejected') as PromiseRejectedResult
    expect((rejected.reason as OfficeTaskError).status).toBe(409)
    expect(events().filter(k => k === 'accept' || k === 'cancel')).toHaveLength(1)
  })
})

describe('assignment, escalation, artifacts, tenancy', () => {
  test('only active employees of this organization can be assigned', async () => {
    await fail(make({ assigneeAgentId: 'ag-off' }), 409)
    await fail(make({ assigneeAgentId: 'ag-other' }), 404)
    const t = await make()
    await fail(assignTask('org-a', 'u1', t.id, 'ag-other'), 404)
    await fail(assignTask('org-a', 'u1', t.id, 'ag-1'), 409)
  })
  test('reassigning an accepted or started task sends it back to todo for the new assignee', async () => {
    const t = await make()
    await transitionTask('org-a', 'u1', t.id, 'start')
    const moved = await assignTask('org-a', 'u1', t.id, 'ag-2', 'Ada is overloaded')
    expect(moved).toMatchObject({ assigneeName: 'Bo', status: 'todo' })
    expect(events()).toContain('reassigned')
    await transitionTask('org-a', 'u1', t.id, 'cancel', { reason: 'done' })
    await fail(assignTask('org-a', 'u1', t.id, 'ag-1'), 409)
  })
  test('escalation needs a reason, raises priority and is recorded', async () => {
    const t = await make()
    await fail(escalateTask('org-a', 'u1', t.id, ''), 400)
    const e = await escalateTask('org-a', 'u1', t.id, 'Customer is waiting')
    expect(e).toMatchObject({ priority: 'urgent', escalationReason: 'Customer is waiting' })
    expect(e.escalatedAt).not.toBeNull()
  })
  test('artifacts are validated, capped at 20, and run outputs must be in this organization', async () => {
    const t = await make()
    const withText = await attachArtifact('org-a', 'u1', t.id, { kind: 'text', name: 'Summary', content: 'ok' })
    expect(withText.artifacts).toHaveLength(1)
    await fail(attachArtifact('org-a', 'u1', t.id, { kind: 'link', name: 'x', url: 'http://insecure.example' }), 400)
    await fail(attachArtifact('org-a', 'u1', t.id, { kind: 'run_output', name: 'theirs', runId: 'run-b' }), 404)
    await attachArtifact('org-a', 'u1', t.id, { kind: 'run_output', name: 'mine', runId: 'run-a' })
    for (let i = 0; i < 18; i++) await attachArtifact('org-a', 'u1', t.id, { kind: 'text', name: `n${i}`, content: 'x' })
    await fail(attachArtifact('org-a', 'u1', t.id, { kind: 'text', name: 'one too many', content: 'x' }), 409)
  })
  test("another organization cannot see or change a task", async () => {
    const t = await make()
    await fail(getTask('org-b', t.id), 404)
    await fail(transitionTask('org-b', 'u9', t.id, 'cancel', { reason: 'x' }), 404)
    expect(await listTasks('org-b')).toEqual([])
  })
  test('editing changes only what was sent; finished tasks are locked', async () => {
    const t = await make()
    expect((await editTask('org-a', 'u1', t.id, { priority: 'high' })).priority).toBe('high')
    await fail(editTask('org-a', 'u1', t.id, {}), 400)
    await transitionTask('org-a', 'u1', t.id, 'cancel', { reason: 'x' })
    await fail(editTask('org-a', 'u1', t.id, { title: 'new' }), 409)
  })
})

describe('linking to real execution records', () => {
  test('a linked task follows its run and records why', async () => {
    const t = await make()
    await transitionTask('org-a', 'u1', t.id, 'accept')
    const linked = await linkRun('org-a', 'u1', t.id, 'run-a')
    expect(linked).toMatchObject({ runId: 'run-a', status: 'in_progress', run: { status: 'running', workflowName: 'Refunds' } })
    ;(tables.virtual_office_runs as any[])[0].status = 'waiting_approval'
    expect((await getTask('org-a', t.id)).task.status).toBe('awaiting_approval')
    Object.assign((tables.virtual_office_runs as any[])[0], { status: 'completed', draft_summary: 'Refund of 20 approved' })
    const list = await listTasks('org-a')
    expect(list[0]).toMatchObject({ status: 'completed', resultSummary: 'Refund of 20 approved' })
    expect(events().filter(k => k === 'run_sync')).toHaveLength(3)
  })
  test('a failed run fails the task with the run error; a blocked task is left alone', async () => {
    const a = await make(); const b = await make({ title: 'Other' })
    await linkRun('org-a', 'u1', a.id, 'run-a'); await linkRun('org-a', 'u1', b.id, 'run-a')
    await transitionTask('org-a', 'u1', b.id, 'block', { reason: 'hold' })
    Object.assign((tables.virtual_office_runs as any[])[0], { status: 'failed', error: 'Provider refused' })
    const got = Object.fromEntries((await listTasks('org-a')).map(t => [t.id, t]))
    expect(got[a.id]).toMatchObject({ status: 'failed', blockedReason: 'Provider refused' })
    expect(got[b.id].status).toBe('blocked')
  })
  test("a run from another organization cannot be linked", async () => {
    const t = await make()
    await fail(linkRun('org-a', 'u1', t.id, 'run-b'), 404)
  })
})

describe('migration', () => {
  test('is service-role only with row level security and a rollback note', () => {
    const sql = readFileSync('supabase/migrations/20261231110000_virtual_office_tasks.sql', 'utf8')
    expect(sql).toContain('enable row level security')
    expect(sql).toContain('revoke all on public.virtual_office_tasks from anon, authenticated')
    expect(sql).toContain('Rollback:')
  })
})
