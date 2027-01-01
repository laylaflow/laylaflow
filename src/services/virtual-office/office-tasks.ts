// ===== Virtual Office tasks — read and write (server) =====
//
// Every change is a conditional update on the status the caller saw, so two people acting at once cannot both win,
// and every change writes one row to virtual_office_task_events. Tasks linked to a run follow that run's real status.

import { supabaseAdmin } from '@/lib/db'
import logger from '@/lib/logger'
import {
  ACTION_TARGET, canTransition, checkArtifact, checkDueAt, checkPriority, checkText, MAX_ARTIFACTS, MAX_TASK_TEXT, MAX_TASK_TITLE, REASON_REQUIRED,
  statusFromRun, TERMINAL_TASK_STATUSES, TASK_STATUSES, type RunStatus, type TaskAction, type TaskArtifact, type TaskPriority, type TaskStatus,
} from './office-task-rules'

export class OfficeTaskError extends Error {
  constructor(message: string, readonly status: 400 | 404 | 409 = 400) { super(message) }
}

type Row = Record<string, unknown>

export interface OfficeTask {
  id: string
  title: string
  description: string
  acceptanceCriteria: string
  priority: TaskPriority
  status: TaskStatus
  assigneeAgentId: string | null
  assigneeName: string | null
  ownerUserId: string | null
  dueAt: string | null
  blockedReason: string
  escalatedAt: string | null
  escalationReason: string
  runId: string | null
  run: { status: string; stage: string; error: string; workflowName: string } | null
  resultSummary: string
  artifacts: TaskArtifact[]
  createdAt: string
  updatedAt: string
  completedAt: string | null
}
export interface OfficeTaskEvent { id: string; kind: string; actor: 'user' | 'system'; fromStatus: string | null; toStatus: string | null; detail: string; createdAt: string }

const COLUMNS = 'id,title,description,acceptance_criteria,priority,status,assignee_agent_id,owner_user_id,due_at,blocked_reason,escalated_at,escalation_reason,run_id,result_summary,artifacts,created_at,updated_at,completed_at'

function mapTask(row: Row, names: Map<string, string>, runs: Map<string, Row>): OfficeTask {
  const runId = row.run_id ? String(row.run_id) : null
  const run = runId ? runs.get(runId) : undefined
  const agentId = row.assignee_agent_id ? String(row.assignee_agent_id) : null
  return {
    id: String(row.id), title: String(row.title), description: String(row.description ?? ''), acceptanceCriteria: String(row.acceptance_criteria ?? ''),
    priority: row.priority as TaskPriority, status: row.status as TaskStatus,
    assigneeAgentId: agentId, assigneeName: agentId ? names.get(agentId) ?? null : null,
    ownerUserId: row.owner_user_id ? String(row.owner_user_id) : null,
    dueAt: row.due_at ? String(row.due_at) : null, blockedReason: String(row.blocked_reason ?? ''),
    escalatedAt: row.escalated_at ? String(row.escalated_at) : null, escalationReason: String(row.escalation_reason ?? ''),
    runId,
    run: run ? { status: String(run.status), stage: String(run.current_stage ?? ''), error: String(run.error ?? ''), workflowName: String(run.workflow_name ?? '') } : null,
    resultSummary: String(row.result_summary ?? ''), artifacts: Array.isArray(row.artifacts) ? (row.artifacts as TaskArtifact[]) : [],
    createdAt: String(row.created_at), updatedAt: String(row.updated_at), completedAt: row.completed_at ? String(row.completed_at) : null,
  }
}

async function writeEvent(orgId: string, taskId: string, event: { kind: string; actor: 'user' | 'system'; userId?: string; from?: string | null; to?: string | null; detail?: string }): Promise<void> {
  const { error } = await supabaseAdmin.from('virtual_office_task_events').insert({
    org_id: orgId, task_id: taskId, kind: event.kind, actor: event.actor, actor_user_id: event.userId ?? null,
    from_status: event.from ?? null, to_status: event.to ?? null, detail: (event.detail ?? '').slice(0, 2000),
  })
  // The change itself already happened; a missing history row is logged, never hidden by failing the request.
  if (error) logger.error({ taskId, error: error.message }, 'Office task history row could not be written')
}

async function activeAgentName(orgId: string, agentId: string): Promise<string> {
  const { data, error } = await supabaseAdmin.from('virtual_office_agents').select('name,status').eq('id', agentId).eq('org_id', orgId).maybeSingle()
  if (error) throw new Error(`The AI employee could not be read: ${error.message}`)
  if (!data) throw new OfficeTaskError('That AI employee does not exist in this organization.', 404)
  if ((data as Row).status !== 'ACTIVE') throw new OfficeTaskError('That AI employee has been offboarded and cannot take tasks.', 409)
  return String((data as Row).name)
}

async function runInOrg(orgId: string, runId: string): Promise<Row> {
  const { data, error } = await supabaseAdmin.from('virtual_office_runs').select('id,status,current_stage,error,workflow_name,draft_summary').eq('id', runId).eq('org_id', orgId).maybeSingle()
  if (error) throw new Error(`The run could not be read: ${error.message}`)
  if (!data) throw new OfficeTaskError('That run does not exist in this organization.', 404)
  return data as Row
}

async function loadSupport(orgId: string, rows: Row[]): Promise<{ names: Map<string, string>; runs: Map<string, Row> }> {
  const agentIds = [...new Set(rows.map(r => r.assignee_agent_id).filter(Boolean).map(String))]
  const runIds = [...new Set(rows.map(r => r.run_id).filter(Boolean).map(String))]
  const names = new Map<string, string>()
  const runs = new Map<string, Row>()
  if (agentIds.length > 0) {
    const { data, error } = await supabaseAdmin.from('virtual_office_agents').select('id,name').eq('org_id', orgId).in('id', agentIds)
    if (error) throw new Error(`AI employees could not be read: ${error.message}`)
    for (const a of (data ?? []) as Row[]) names.set(String(a.id), String(a.name))
  }
  if (runIds.length > 0) {
    const { data, error } = await supabaseAdmin.from('virtual_office_runs').select('id,status,current_stage,error,workflow_name,draft_summary').eq('org_id', orgId).in('id', runIds)
    if (error) throw new Error(`Runs could not be read: ${error.message}`)
    for (const r of (data ?? []) as Row[]) runs.set(String(r.id), r)
  }
  return { names, runs }
}

/** Moves linked, unfinished tasks to match their run. Returns the rows as they are after the move. */
async function reconcileWithRuns(orgId: string, rows: Row[], runs: Map<string, Row>): Promise<Row[]> {
  const out: Row[] = []
  for (const row of rows) {
    const run = row.run_id ? runs.get(String(row.run_id)) : undefined
    const target = run ? statusFromRun(row.status as TaskStatus, run.status as RunStatus) : null
    if (!run || !target) { out.push(row); continue }
    const patch: Row = { status: target, updated_at: new Date().toISOString() }
    if (target === 'completed') { patch.completed_at = new Date().toISOString(); if (!row.result_summary) patch.result_summary = String(run.draft_summary || 'Completed by the linked run.').slice(0, 8000) }
    if (target === 'failed') patch.blocked_reason = String(run.error || 'The linked run failed.').slice(0, 2000)
    const { data, error } = await supabaseAdmin.from('virtual_office_tasks').update(patch).eq('id', row.id).eq('org_id', orgId).eq('status', row.status).select(COLUMNS)
    if (error) { logger.error({ taskId: row.id, error: error.message }, 'Office task could not follow its run'); out.push(row); continue }
    const updated = (data ?? [])[0] as Row | undefined
    if (!updated) { out.push(row); continue } // someone else changed it first; theirs wins
    await writeEvent(orgId, String(row.id), { kind: 'run_sync', actor: 'system', from: String(row.status), to: target, detail: `Linked run ${String(run.id)} is ${String(run.status)}` })
    out.push(updated)
  }
  return out
}

export async function listTasks(orgId: string, filter: { status?: string; agentId?: string } = {}, limit = 200): Promise<OfficeTask[]> {
  let query = supabaseAdmin.from('virtual_office_tasks').select(COLUMNS).eq('org_id', orgId).order('created_at', { ascending: false }).limit(Math.min(Math.max(limit, 1), 500))
  if (filter.status) {
    if (!(TASK_STATUSES as readonly string[]).includes(filter.status)) throw new OfficeTaskError('That status filter is not valid.')
    query = query.eq('status', filter.status)
  }
  if (filter.agentId) query = query.eq('assignee_agent_id', filter.agentId)
  const { data, error } = await query
  if (error) throw new Error(`Tasks could not be read: ${error.message}`)
  const rows = (data ?? []) as Row[]
  const { names, runs } = await loadSupport(orgId, rows)
  const reconciled = await reconcileWithRuns(orgId, rows, runs)
  return reconciled.map(r => mapTask(r, names, runs))
}

export async function getTask(orgId: string, taskId: string): Promise<{ task: OfficeTask; events: OfficeTaskEvent[] }> {
  const { data, error } = await supabaseAdmin.from('virtual_office_tasks').select(COLUMNS).eq('id', taskId).eq('org_id', orgId).maybeSingle()
  if (error) throw new Error(`The task could not be read: ${error.message}`)
  if (!data) throw new OfficeTaskError('Task not found.', 404)
  const { names, runs } = await loadSupport(orgId, [data as Row])
  const [row] = await reconcileWithRuns(orgId, [data as Row], runs)
  const { data: events, error: eventError } = await supabaseAdmin.from('virtual_office_task_events').select('id,kind,actor,from_status,to_status,detail,created_at').eq('task_id', taskId).eq('org_id', orgId).order('created_at', { ascending: true }).limit(200)
  if (eventError) throw new Error(`The task history could not be read: ${eventError.message}`)
  return {
    task: mapTask(row, names, runs),
    events: ((events ?? []) as Row[]).map(e => ({ id: String(e.id), kind: String(e.kind), actor: e.actor as 'user' | 'system', fromStatus: e.from_status ? String(e.from_status) : null, toStatus: e.to_status ? String(e.to_status) : null, detail: String(e.detail ?? ''), createdAt: String(e.created_at) })),
  }
}

export async function createTask(orgId: string, userId: string, raw: Record<string, unknown>): Promise<OfficeTask> {
  const title = checkText(raw.title, 'The title', MAX_TASK_TITLE, true)
  const description = checkText(raw.description, 'The description', MAX_TASK_TEXT, false)
  const criteria = checkText(raw.acceptanceCriteria, 'The acceptance criteria', MAX_TASK_TEXT, false)
  const priority = checkPriority(raw.priority)
  const dueAt = checkDueAt(raw.dueAt)
  for (const c of [title, description, criteria, priority, dueAt]) if (!c.ok) throw new OfficeTaskError(c.message)
  const agentId = typeof raw.assigneeAgentId === 'string' && raw.assigneeAgentId ? raw.assigneeAgentId : null
  if (agentId) await activeAgentName(orgId, agentId)
  const { data, error } = await supabaseAdmin.from('virtual_office_tasks').insert({
    org_id: orgId, title: (title as { value: string }).value, description: (description as { value: string }).value, acceptance_criteria: (criteria as { value: string }).value,
    priority: (priority as { value: TaskPriority }).value, status: 'todo', blocked_reason: '', escalation_reason: '', result_summary: '', artifacts: [], due_at: (dueAt as { value: string | null }).value, assignee_agent_id: agentId, owner_user_id: userId,
  }).select(COLUMNS).single()
  if (error || !data) throw new Error(`The task could not be created: ${error?.message ?? 'no row returned'}`)
  await writeEvent(orgId, String((data as Row).id), { kind: 'created', actor: 'user', userId, to: 'todo', detail: agentId ? `Assigned to ${agentId}` : 'Unassigned' })
  const { names, runs } = await loadSupport(orgId, [data as Row])
  return mapTask(data as Row, names, runs)
}

async function conditionalUpdate(orgId: string, task: Row, patch: Row): Promise<Row> {
  const { data, error } = await supabaseAdmin.from('virtual_office_tasks').update({ ...patch, updated_at: new Date().toISOString() }).eq('id', task.id).eq('org_id', orgId).eq('status', task.status).select(COLUMNS)
  if (error) throw new Error(`The task could not be updated: ${error.message}`)
  const row = (data ?? [])[0] as Row | undefined
  if (!row) throw new OfficeTaskError('Someone else changed this task first. Reload it and try again.', 409)
  return row
}

async function loadRow(orgId: string, taskId: string): Promise<Row> {
  const { data, error } = await supabaseAdmin.from('virtual_office_tasks').select(COLUMNS).eq('id', taskId).eq('org_id', orgId).maybeSingle()
  if (error) throw new Error(`The task could not be read: ${error.message}`)
  if (!data) throw new OfficeTaskError('Task not found.', 404)
  return data as Row
}

export async function transitionTask(orgId: string, userId: string, taskId: string, action: TaskAction, input: { reason?: unknown; resultSummary?: unknown } = {}): Promise<OfficeTask> {
  const target = ACTION_TARGET[action]
  if (!target) throw new OfficeTaskError('That action is not supported.')
  const row = await loadRow(orgId, taskId)
  const from = row.status as TaskStatus
  if (!canTransition(from, target)) throw new OfficeTaskError(`A ${from.replace(/_/g, ' ')} task cannot be moved to ${target.replace(/_/g, ' ')}.`, 409)
  if ((action === 'start' || action === 'accept') && !row.assignee_agent_id) throw new OfficeTaskError('Assign the task to an AI employee first.')
  const reason = checkText(input.reason, 'The reason', 2000, REASON_REQUIRED.has(action))
  if (!reason.ok) throw new OfficeTaskError(reason.message)
  const patch: Row = { status: target }
  if (action === 'complete') {
    const summary = checkText(input.resultSummary, 'The result summary', 8000, true)
    if (!summary.ok) throw new OfficeTaskError(summary.message)
    patch.result_summary = summary.value
    patch.completed_at = new Date().toISOString()
  }
  if (action === 'block' || action === 'fail') patch.blocked_reason = reason.value
  if (action === 'unblock' || action === 'retry' || action === 'return_to_work') patch.blocked_reason = ''
  const updated = await conditionalUpdate(orgId, row, patch)
  await writeEvent(orgId, taskId, { kind: action, actor: 'user', userId, from, to: target, detail: reason.value })
  const { names, runs } = await loadSupport(orgId, [updated])
  return mapTask(updated, names, runs)
}

/** Reassign (or unassign with null). A task someone already accepted or started goes back to todo for the new assignee. */
export async function assignTask(orgId: string, userId: string, taskId: string, agentId: string | null, reason?: unknown): Promise<OfficeTask> {
  const row = await loadRow(orgId, taskId)
  const from = row.status as TaskStatus
  if (TERMINAL_TASK_STATUSES.has(from)) throw new OfficeTaskError('A finished task cannot be reassigned.', 409)
  const why = checkText(reason, 'The reason', 2000, false)
  if (!why.ok) throw new OfficeTaskError(why.message)
  if (agentId) await activeAgentName(orgId, agentId)
  if ((row.assignee_agent_id ? String(row.assignee_agent_id) : null) === agentId) throw new OfficeTaskError('The task is already assigned to that AI employee.', 409)
  const resetsToTodo = from === 'accepted' || from === 'in_progress'
  const updated = await conditionalUpdate(orgId, row, { assignee_agent_id: agentId, ...(resetsToTodo ? { status: 'todo' } : {}) })
  await writeEvent(orgId, taskId, { kind: row.assignee_agent_id ? 'reassigned' : 'assigned', actor: 'user', userId, from, to: resetsToTodo ? 'todo' : from, detail: `${row.assignee_agent_id ?? 'nobody'} -> ${agentId ?? 'nobody'}${why.value ? `: ${why.value}` : ''}` })
  const { names, runs } = await loadSupport(orgId, [updated])
  return mapTask(updated, names, runs)
}

/** Flag a task for attention: urgent priority, a stated reason, and a history entry. */
export async function escalateTask(orgId: string, userId: string, taskId: string, reason: unknown): Promise<OfficeTask> {
  const row = await loadRow(orgId, taskId)
  if (TERMINAL_TASK_STATUSES.has(row.status as TaskStatus)) throw new OfficeTaskError('A finished task cannot be escalated.', 409)
  const why = checkText(reason, 'The reason', 2000, true)
  if (!why.ok) throw new OfficeTaskError(why.message)
  const updated = await conditionalUpdate(orgId, row, { escalated_at: new Date().toISOString(), escalation_reason: why.value, priority: 'urgent' })
  await writeEvent(orgId, taskId, { kind: 'escalated', actor: 'user', userId, from: String(row.status), to: String(row.status), detail: why.value })
  const { names, runs } = await loadSupport(orgId, [updated])
  return mapTask(updated, names, runs)
}

export async function attachArtifact(orgId: string, userId: string, taskId: string, rawArtifact: unknown): Promise<OfficeTask> {
  const checked = checkArtifact(rawArtifact)
  if (!checked.ok) throw new OfficeTaskError(checked.message)
  if (checked.value.kind === 'run_output') await runInOrg(orgId, checked.value.runId)
  const row = await loadRow(orgId, taskId)
  const existing = Array.isArray(row.artifacts) ? (row.artifacts as TaskArtifact[]) : []
  if (existing.length >= MAX_ARTIFACTS) throw new OfficeTaskError(`A task can hold at most ${MAX_ARTIFACTS} artifacts.`, 409)
  const updated = await conditionalUpdate(orgId, row, { artifacts: [...existing, checked.value] })
  await writeEvent(orgId, taskId, { kind: 'artifact_attached', actor: 'user', userId, detail: `${checked.value.kind}: ${checked.value.name}` })
  const { names, runs } = await loadSupport(orgId, [updated])
  return mapTask(updated, names, runs)
}

/** Connect a task to the run that executes it. The run must belong to this organization. */
export async function linkRun(orgId: string, userId: string, taskId: string, runId: string): Promise<OfficeTask> {
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(runId)) throw new OfficeTaskError('The run id is not valid.')
  await runInOrg(orgId, runId)
  const row = await loadRow(orgId, taskId)
  if (TERMINAL_TASK_STATUSES.has(row.status as TaskStatus)) throw new OfficeTaskError('A finished task cannot be linked to a run.', 409)
  const updated = await conditionalUpdate(orgId, row, { run_id: runId })
  await writeEvent(orgId, taskId, { kind: 'run_linked', actor: 'user', userId, detail: runId })
  const { names, runs } = await loadSupport(orgId, [updated])
  const [synced] = await reconcileWithRuns(orgId, [updated], runs)
  return mapTask(synced, names, runs)
}

export async function editTask(orgId: string, userId: string, taskId: string, raw: Record<string, unknown>): Promise<OfficeTask> {
  const row = await loadRow(orgId, taskId)
  if (TERMINAL_TASK_STATUSES.has(row.status as TaskStatus)) throw new OfficeTaskError('A finished task cannot be edited.', 409)
  const patch: Row = {}
  if (raw.title !== undefined) { const c = checkText(raw.title, 'The title', MAX_TASK_TITLE, true); if (!c.ok) throw new OfficeTaskError(c.message); patch.title = c.value }
  if (raw.description !== undefined) { const c = checkText(raw.description, 'The description', MAX_TASK_TEXT, false); if (!c.ok) throw new OfficeTaskError(c.message); patch.description = c.value }
  if (raw.acceptanceCriteria !== undefined) { const c = checkText(raw.acceptanceCriteria, 'The acceptance criteria', MAX_TASK_TEXT, false); if (!c.ok) throw new OfficeTaskError(c.message); patch.acceptance_criteria = c.value }
  if (raw.priority !== undefined) { const c = checkPriority(raw.priority); if (!c.ok) throw new OfficeTaskError(c.message); patch.priority = c.value }
  if (raw.dueAt !== undefined) { const c = checkDueAt(raw.dueAt); if (!c.ok) throw new OfficeTaskError(c.message); patch.due_at = c.value }
  if (Object.keys(patch).length === 0) throw new OfficeTaskError('Nothing to change.')
  const updated = await conditionalUpdate(orgId, row, patch)
  await writeEvent(orgId, taskId, { kind: 'edited', actor: 'user', userId, detail: Object.keys(patch).join(', ') })
  const { names, runs } = await loadSupport(orgId, [updated])
  return mapTask(updated, names, runs)
}
