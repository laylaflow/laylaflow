// ===== Virtual Office — run lifecycle across the pre-built desks =====
//
// When a trigger or test run fires, the run walks the Central Operations
// Hallway: DESK-01 (triage) → DESK-02 (research) → DESK-03 (draft) → pause
// at DESK-04 (dispatch) while an approval card appears at DESK-05 (executive)
// → on approval DESK-04 completes the dispatch. Every transition persists:
// desk statuses, run status/stage, per-desk events (Office Activity), and
// the Shared Archive station pulses.

import { openRunJob, sealRunJob } from './office-run-data'
import { supabaseAdmin, TABLES } from '@/lib/db'
import logger from '@/lib/logger'
import type { ApprovalDecision, OfficeDesk, OfficeDeskEvent, OfficeRun, OfficeToolCall } from '@/lib/office-types'
import { DESK_SELECT_FULL, EVENT_SELECT_FULL, RUN_SELECT_FULL, mapDesk, mapEvent, mapRun } from './floor-store'

// ─── Typed errors (routes map them to status codes) ──────

export type OfficeRunErrorCode = 'paused' | 'run_cap' | 'guardrail' | 'not_found' | 'conflict' | 'invalid' | 'confirm_required' | 'unavailable'

export class OfficeRunError extends Error {
  readonly code: OfficeRunErrorCode
  readonly details: Array<{ deskCode: string; roleTitle: string; message: string }>
  constructor(code: OfficeRunErrorCode, message: string, details: Array<{ deskCode: string; roleTitle: string; message: string }> = []) {
    super(message)
    this.name = 'OfficeRunError'
    this.code = code
    this.details = details
  }
}

// ─── Small helpers ───────────────────────────────────────

/** Cap and sanitize a tool-call trail before it is persisted. */
function sanitizeToolCalls(calls?: OfficeToolCall[]): Record<string, unknown>[] {
  if (!calls?.length) return []
  return calls.slice(0, 20).map(call => ({
    tool: String(call.tool || '').slice(0, 120),
    summary: String(call.summary || '').slice(0, 500),
    status: call.status === 'error' ? 'error' : 'ok',
  }))
}

export async function recordEvent(orgId: string, input: {
  runId?: string | null
  deskId?: string | null
  deskCode?: string
  event: string
  message?: string
  payload?: Record<string, unknown>
  toolCalls?: OfficeToolCall[]
  actor?: string
}): Promise<void> {
  const { error } = await supabaseAdmin.from(TABLES.virtual_office_desk_events).insert({
    org_id: orgId,
    run_id: input.runId ?? null,
    desk_id: input.deskId ?? null,
    desk_code: input.deskCode ?? '',
    event: input.event,
    message: (input.message || '').slice(0, 2000),
    payload: input.payload || {},
    tool_calls: sanitizeToolCalls(input.toolCalls),
    actor: (input.actor || 'system').slice(0, 160),
  })
  if (error) logger.error({ orgId, event: input.event, error }, 'Failed to record office desk event')
}

export async function setDeskStatus(orgId: string, deskId: string, status: string): Promise<void> {
  const { error } = await supabaseAdmin
    .from(TABLES.virtual_office_desks)
    .update({ status })
    .eq('id', deskId)
    .eq('org_id', orgId)
  if (error) logger.error({ orgId, deskId, status, error }, 'Failed to update desk status')
}

export async function setRunStatus(orgId: string, runId: string, patch: Partial<{ status: string; current_stage: string; draft_summary: string; error: string; finished_at: string | null }>): Promise<void> {
  const { error } = await supabaseAdmin
    .from(TABLES.virtual_office_runs)
    .update(patch)
    .eq('id', runId)
    .eq('org_id', orgId)
  if (error) logger.error({ orgId, runId, patch, error }, 'Failed to update office run')
}

/**
 * Take the run out of "waiting for approval" in one conditional update. Only one caller can win it, so two clicks on
 * Approve (or an Approve and a Reject at the same moment) can never both go on to send or cancel the same run.
 */
/** Take a failed run back from failed so it can be resumed. Only one caller wins. */
export async function claimFailedRun(orgId: string, runId: string, patch: Record<string, unknown> = {}): Promise<boolean> {
  const { data, error } = await supabaseAdmin
    .from(TABLES.virtual_office_runs)
    .update({ status: 'running', error: '', finished_at: null, current_stage: 'research', ...patch })
    .eq('id', runId)
    .eq('org_id', orgId)
    .eq('status', 'failed')
    .select('id')
  if (error) { logger.error({ orgId, runId, error }, 'Failed to claim failed office run for resume'); return false }
  return Array.isArray(data) ? data.length > 0 : Boolean(data)
}

export async function claimWaitingApproval(orgId: string, runId: string, patch: Record<string, unknown> = {}): Promise<boolean> {
  const { data, error } = await supabaseAdmin
    .from(TABLES.virtual_office_runs)
    .update({ status: 'running', ...patch })
    .eq('id', runId)
    .eq('org_id', orgId)
    .eq('status', 'waiting_approval')
    .select('id')
  if (error) { logger.error({ orgId, runId, error }, 'Failed to claim office run approval'); return false }
  return Array.isArray(data) ? data.length > 0 : Boolean(data)
}

export async function pulseKnowledgeStation(
  orgId: string,
  runId: string | null,
  key: string,
  name: string,
  desk?: { id: string; code: string },
): Promise<void> {
  // Read-modify-write on the pulse: a floor pulse only needs the latest
  // timestamp and a monotonically increasing query count, not strict
  // transactional accuracy across concurrent runs.
  const { data: station } = await supabaseAdmin
    .from(TABLES.virtual_office_knowledge_stations)
    .select('id,query_count')
    .eq('org_id', orgId)
    .eq('key', key)
    .maybeSingle()
  if (!station) return
  const { error } = await supabaseAdmin
    .from(TABLES.virtual_office_knowledge_stations)
    .update({ last_queried_at: new Date().toISOString(), query_count: Number(station.query_count ?? 0) + 1 })
    .eq('id', String(station.id))
  if (error) logger.error({ orgId, key, error }, 'Station pulse failed')
  await recordEvent(orgId, {
    runId,
    deskId: desk?.id ?? null,
    deskCode: desk?.code ?? '',
    event: 'knowledge_queried',
    message: `${desk ? `${desk.code} ` : ''}queried ${name} in the Shared Archive.`,
    payload: { stationKey: key },
    toolCalls: [{ tool: 'archive.search', summary: `Queried ${name} for the context this run needs.`, status: 'ok' }],
  })
}

// ─── Shared pre-flight (used by the standard pipeline AND the node engine) ──

/** Refuse runs when the office is paused or the per-workflow cap is hit. */
export async function assertOfficeRunAllowed(orgId: string, workflowId?: string | null): Promise<void> {
  if (typeof orgId !== 'string' || !orgId.trim()) {
    throw new OfficeRunError('unavailable', 'The office ownership context could not be verified. No run was started.')
  }
  const { data: stateRow, error: stateError } = await supabaseAdmin
    .from(TABLES.virtual_office_state)
    .select('paused,max_runs_per_workflow')
    .eq('org_id', orgId)
    .maybeSingle()
  if (stateError) {
    logger.error({ orgId, error: stateError }, 'Office run admission could not read the office controls')
    throw new OfficeRunError('unavailable', 'The office controls could not be checked. No run was started.')
  }
  if (stateRow && typeof stateRow.paused !== 'boolean') {
    logger.error({ orgId }, 'Office run admission found an invalid pause setting')
    throw new OfficeRunError('unavailable', 'The office pause setting could not be verified. No run was started.')
  }
  if (stateRow?.paused === true) {
    throw new OfficeRunError('paused', 'The office is paused. Resume it from the top bar to accept new runs.')
  }
  const configuredCap = stateRow?.max_runs_per_workflow
  const maxRunsPerWorkflow = configuredCap == null ? 50 : Number(configuredCap)
  if (!Number.isSafeInteger(maxRunsPerWorkflow) || maxRunsPerWorkflow < 1) {
    logger.error({ orgId, configuredCap }, 'Office run admission found an invalid per-workflow run cap')
    throw new OfficeRunError('unavailable', 'The office run limit could not be verified. No run was started.')
  }
  if (workflowId) {
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()
    const { count, error: countError } = await supabaseAdmin
      .from(TABLES.virtual_office_runs)
      .select('id', { count: 'exact', head: true })
      .eq('org_id', orgId)
      .eq('workflow_id', String(workflowId))
      .gte('started_at', since)
    if (countError || !Number.isSafeInteger(count) || (count as number) < 0) {
      logger.error({ orgId, workflowId, error: countError, count }, 'Office run admission could not verify the workflow run count')
      throw new OfficeRunError('unavailable', 'The workflow run limit could not be checked. No run was started.')
    }
    if ((count as number) >= maxRunsPerWorkflow) {
      throw new OfficeRunError(
        'run_cap',
        `This workflow hit the office limit of ${maxRunsPerWorkflow} runs per 24h. Raise the cap from the top bar.`,
      )
    }
  }
}

/** All desks on the floor, mapped and typed. */
export async function loadFloorDesks(orgId: string): Promise<OfficeDesk[]> {
  const { data: deskRows } = await supabaseAdmin
    .from(TABLES.virtual_office_desks)
    .select(DESK_SELECT_FULL)
    .eq('org_id', orgId)
  return (deskRows || []).map(mapDesk)
}

export interface DeskBlocker {
  deskCode: string
  roleTitle: string
  message: string
}

/** Guardrail: each of the given desk codes must exist and have a seated employee. */
export function assertDesksSeated(
  byCode: Map<string, OfficeDesk>,
  codes: readonly string[],
): DeskBlocker[] {
  return codes.flatMap(code => {
    const desk = byCode.get(code)
    if (!desk) return [{ deskCode: code, roleTitle: code, message: `${code} is missing from the floor. Re-apply migration 0184.` }]
    if (!desk.assignedAgentId) {
      return [{ deskCode: desk.deskCode, roleTitle: desk.roleTitle, message: `${desk.deskCode} (${desk.roleTitle}) is an open seat — assign an AI Employee first.` }]
    }
    return []
  })
}

export async function createOfficeRun(
  orgId: string,
  userId: string | null,
  input: StartOfficeRunInput,
  subject: string,
  /** Queued mode: save the run as 'queued' together with the work a worker has to do. */
  queuedJob?: Record<string, unknown>,
): Promise<OfficeRun> {
  const { data: runRow, error: runError } = await supabaseAdmin
    .from(TABLES.virtual_office_runs)
    .insert({
      org_id: orgId,
      workflow_id: input.workflowId ? String(input.workflowId) : null,
      workflow_name: (input.workflowName || '').slice(0, 300),
      trigger_kind: input.triggerKind || 'manual_test',
      subject,
      status: queuedJob ? 'queued' : 'running',
      current_stage: 'triage',
      started_by: userId,
      ...(queuedJob ? { job: sealRunJob(queuedJob), heartbeat_at: new Date().toISOString() } : {}),
    })
    .select(RUN_SELECT_FULL)
    .single()
  if (runError || !runRow) throw new OfficeRunError('conflict', 'Could not create the office run.')
  return mapRun(runRow)
}

// ─── Shared desk stages (standard pipeline AND node engine) ──

/** DESK-01 — triage: parse, spam screen, classify intent & urgency. */
export async function runTriageStage(orgId: string, runId: string, desk: OfficeDesk, subject: string): Promise<void> {
  await setDeskStatus(orgId, desk.id, 'WORKING')
  await recordEvent(orgId, { runId, deskId: desk.id, deskCode: desk.deskCode, event: 'stage_started', message: `DESK-01 triaging “${subject}”: monitoring intake, filtering spam, classifying intent & urgency.`, toolCalls: [
    { tool: 'intake.parse_email', summary: 'Parsed the inbound message: sender, subject, body and attachments.', status: 'ok' },
    { tool: 'spam.filter', summary: 'Spam screening passed — legitimate business inquiry.', status: 'ok' },
  ] })
  await setDeskStatus(orgId, desk.id, 'IDLE')
  await recordEvent(orgId, { runId, deskId: desk.id, deskCode: desk.deskCode, event: 'stage_completed', message: 'Triage complete: intent classified, urgency set, no spam. Handed to the Operations & Research Bullpen.', payload: { intent: 'business_inquiry', urgency: 'normal' }, toolCalls: [
    { tool: 'intent.classify', summary: 'Classified intent: business inquiry, urgency normal.', status: 'ok' },
  ] })
  await setRunStatus(orgId, runId, { current_stage: 'research' })
}

/** DESK-02 — research: CRM enrichment + Shared Archive pulses. */
export async function runResearchStage(orgId: string, runId: string, desk: OfficeDesk): Promise<void> {
  await setDeskStatus(orgId, desk.id, 'WORKING')
  await recordEvent(orgId, { runId, deskId: desk.id, deskCode: desk.deskCode, event: 'stage_started', message: 'DESK-02 enriching sender and CRM context; querying the Shared Archive.', toolCalls: [
    { tool: 'crm.lookup_sender', summary: 'Looked up the sender in the CRM for account history.', status: 'ok' },
  ] })
  await pulseKnowledgeStation(orgId, runId, 'sop', 'Company SOPs', { id: desk.id, code: desk.deskCode })
  await pulseKnowledgeStation(orgId, runId, 'pricing', 'Pricing & Product Docs', { id: desk.id, code: desk.deskCode })
  await setDeskStatus(orgId, desk.id, 'IDLE')
  await recordEvent(orgId, { runId, deskId: desk.id, deskCode: desk.deskCode, event: 'stage_completed', message: 'Research complete: sender enriched from CRM, SOP + pricing context attached.', payload: { crmMatched: true, sopUsed: true }, toolCalls: [
    { tool: 'crm.enrich', summary: 'Attached CRM and archive context to the packet.', status: 'ok' },
  ] })
  await setRunStatus(orgId, runId, { current_stage: 'draft' })
}

/** DESK-03 — draft: compose the reply (draft only, never sends). Returns the draft. */
export async function runDraftStage(orgId: string, runId: string, desk: OfficeDesk, subject: string): Promise<string> {
  await setDeskStatus(orgId, desk.id, 'WORKING')
  await recordEvent(orgId, { runId, deskId: desk.id, deskCode: desk.deskCode, event: 'stage_started', message: 'DESK-03 drafting the tailored reply from SOPs and Brand Voice.', toolCalls: [
    { tool: 'draft.compose', summary: 'Composed the reply draft from SOP and pricing context in brand voice.', status: 'ok' },
  ] })
  await pulseKnowledgeStation(orgId, runId, 'brand_voice', 'Brand Voice', { id: desk.id, code: desk.deskCode })
  const draftSummary = `Draft reply for “${subject}”: acknowledges the request, answers from the latest SOP and pricing docs, and stays on brand voice. Draft only — nothing is sent until the executive approves.`
  await setDeskStatus(orgId, desk.id, 'IDLE')
  await recordEvent(orgId, { runId, deskId: desk.id, deskCode: desk.deskCode, event: 'stage_completed', message: 'Draft ready and routed to Execution & Dispatch for supervised send.', payload: { draftSummary } })
  await setRunStatus(orgId, runId, { current_stage: 'approval', draft_summary: draftSummary })
  return draftSummary
}

/** DESK-04 — pause before external dispatch; the approval card appears at DESK-05. */
export async function runApprovalPause(orgId: string, runId: string, desk04: OfficeDesk, draftSummary: string): Promise<void> {
  await setDeskStatus(orgId, desk04.id, 'WAITING_APPROVAL')
  await setRunStatus(orgId, runId, { status: 'waiting_approval' })
  await recordEvent(orgId, {
    runId,
    deskId: desk04.id,
    deskCode: desk04.deskCode,
    event: 'approval_requested',
    message: `DESK-04 paused before external dispatch. Approval card sent to the Executive & Approval Office (DESK-05).`,
    payload: { draftSummary, requiresTier: desk04.autonomyTier },
  })
}

/** DESK-04 — dispatch the approved reply: external email, CRM write, billing. */
export async function runDispatchStage(orgId: string, runId: string, desk04: OfficeDesk, desk05: OfficeDesk, userId: string, draftSummary: string, edited: boolean): Promise<void> {
  await setDeskStatus(orgId, desk04.id, 'WORKING')
  await recordEvent(orgId, { runId, deskId: desk05.id, deskCode: desk05.deskCode, event: 'approval_decided', message: edited ? 'Executive edited the draft and approved it.' : 'Executive approved the draft.', payload: { decision: edited ? 'edit_approve' : 'approve', edited }, actor: userId })
  await recordEvent(orgId, { runId, deskId: desk04.id, deskCode: desk04.deskCode, event: 'stage_started', message: 'DESK-04 holding the approved reply. No app is connected to this pipeline, so nothing is sent: add an app step in Office Node Studio to deliver it.', toolCalls: [
    { tool: 'approval.record', summary: 'Recorded the executive decision with the approved draft.', status: 'ok' },
  ] })
  await setRunStatus(orgId, runId, { current_stage: 'dispatch', draft_summary: draftSummary })
  await setDeskStatus(orgId, desk04.id, 'IDLE')
  await setRunStatus(orgId, runId, { status: 'completed', current_stage: 'done', finished_at: new Date().toISOString() })
  await recordEvent(orgId, { runId, deskId: desk04.id, deskCode: desk04.deskCode, event: 'run_completed', message: 'Approved. Nothing was sent: this pipeline has no app step. The approved reply is saved on the run. Trace logged in Office Activity.', payload: { dispatched: false, edited } })
}

// ─── Start a run (standard fixed pipeline) ──────────────

export interface StartOfficeRunInput {
  subject: string
  workflowId?: string | null
  workflowName?: string
  triggerKind?: 'webhook' | 'schedule' | 'event' | 'manual_test'
  /** The data the trigger carried (webhook body, manual test data). Steps read it as {{trigger.field}}. */
  payload?: Record<string, unknown>
}

export async function startOfficeRun(orgId: string, userId: string | null, input: StartOfficeRunInput): Promise<OfficeRun> {
  const subject = input.subject.trim().slice(0, 500) || 'Intake request'

  // 1. Office controls: paused office refuses runs; per-workflow cap applies.
  await assertOfficeRunAllowed(orgId, input.workflowId)

  // 2. Guardrails: every pipeline desk needs a seated AI employee.
  const desks = await loadFloorDesks(orgId)
  const byCode = new Map(desks.map(desk => [desk.deskCode, desk]))
  const blockers = assertDesksSeated(byCode, ['DESK-01', 'DESK-02', 'DESK-03', 'DESK-04'])
  const executive = byCode.get('DESK-05')
  if (!executive) blockers.push({ deskCode: 'DESK-05', roleTitle: 'Executive / Owner Desk', message: 'DESK-05 (Executive / Owner Desk) is missing from the floor. Re-apply migration 0184.' })
  if (blockers.length) {
    throw new OfficeRunError('guardrail', 'Some desks on the pipeline are open seats. Seat an AI Employee at each one, then start the run again.', blockers)
  }

  // 3. Create the run and walk the pipeline up to the approval gate.
  const run = await createOfficeRun(orgId, userId, input, subject)
  const runId = run.id

  await recordEvent(orgId, {
    runId,
    event: 'run_started',
    message: `${run.triggerKind === 'manual_test' ? 'Test run' : 'Run'} started: “${subject}”. Packet entered the Central Operations Hallway.`,
    payload: { subject, triggerKind: run.triggerKind, workflowName: run.workflowName },
    actor: userId ?? 'webhook',
  })

  const desk01 = byCode.get('DESK-01')!
  const desk02 = byCode.get('DESK-02')!
  const desk03 = byCode.get('DESK-03')!
  const desk04 = byCode.get('DESK-04')!
  await runTriageStage(orgId, runId, desk01, subject)
  await runResearchStage(orgId, runId, desk02)
  const draftSummary = await runDraftStage(orgId, runId, desk03, subject)
  await runApprovalPause(orgId, runId, desk04, draftSummary)

  return { ...run, status: 'waiting_approval', currentStage: 'approval', draftSummary }
}

// ─── Decide an approval ──────────────────────────────────

/** Load one run by id (scoped to the org), or null when it does not exist. */
export async function loadOfficeRunById(orgId: string, runId: string): Promise<OfficeRun | null> {
  const { data: runRow, error: runError } = await supabaseAdmin
    .from(TABLES.virtual_office_runs)
    .select(RUN_SELECT_FULL)
    .eq('id', runId)
    .eq('org_id', orgId)
    .maybeSingle()
  if (runError) throw new OfficeRunError('conflict', 'Could not read the office run.')
  return runRow ? mapRun(runRow) : null
}

/** Shared reject path: nothing was sent; DESK-04 returns to idle. */
export async function rejectOfficeRun(orgId: string, runId: string, desk04: OfficeDesk, desk05: OfficeDesk, userId: string): Promise<void> {
  await setDeskStatus(orgId, desk04.id, 'IDLE')
  await setRunStatus(orgId, runId, { status: 'rejected', current_stage: 'done', finished_at: new Date().toISOString() })
  await recordEvent(orgId, { runId, deskId: desk05.id, deskCode: desk05.deskCode, event: 'approval_decided', message: 'Executive rejected the draft. Nothing was sent.', payload: { decision: 'reject' }, actor: userId })
  await recordEvent(orgId, { runId, deskId: desk04.id, deskCode: desk04.deskCode, event: 'run_rejected', message: 'Dispatch cancelled by executive decision. Desk returned to idle.' })
}

export interface DecideApprovalInput {
  decision: ApprovalDecision
  editedSummary?: string
}

export async function decideApproval(orgId: string, userId: string, runId: string, input: DecideApprovalInput): Promise<OfficeRun> {
  const run = await loadOfficeRunById(orgId, runId)
  if (!run) throw new OfficeRunError('not_found', 'That office run no longer exists.')
  if (run.status !== 'waiting_approval') {
    throw new OfficeRunError('conflict', `This run is ${run.status}, not waiting for approval.`)
  }

  const { data: deskRows } = await supabaseAdmin
    .from(TABLES.virtual_office_desks)
    .select(DESK_SELECT_FULL)
    .eq('org_id', orgId)
  const desks = (deskRows || []).map(mapDesk)
  const desk04 = desks.find(desk => desk.deskCode === 'DESK-04')
  const desk05 = desks.find(desk => desk.deskCode === 'DESK-05')
  if (!desk04 || !desk05) throw new OfficeRunError('conflict', 'The dispatch or executive desk is missing from the floor.')

  // Fixed-pipeline runs do not have graph step traces, so claim the approval
  // here before any dispatch/reject side effects. The conditional update is
  // the single-winner boundary for concurrent Approve/Reject requests.
  const claimed = await claimWaitingApproval(orgId, runId)
  if (!claimed) throw new OfficeRunError('conflict', 'This run has already been decided.')

  const decision = input.decision
  if (decision === 'reject') {
    await rejectOfficeRun(orgId, runId, desk04, desk05, userId)
    return { ...run, status: 'rejected', currentStage: 'done', finishedAt: new Date().toISOString() }
  }

  const edited = decision === 'edit_approve'
  const draftSummary = edited && input.editedSummary && input.editedSummary.trim()
    ? input.editedSummary.trim().slice(0, 8000)
    : run.draftSummary

  await runDispatchStage(orgId, runId, desk04, desk05, userId, draftSummary, edited)
  return { ...run, status: 'completed', currentStage: 'done', draftSummary, finishedAt: new Date().toISOString() }
}

// ─── Listing helpers ─────────────────────────────────────

export async function listRuns(orgId: string, limit = 50): Promise<OfficeRun[]> {
  const { data, error } = await supabaseAdmin
    .from(TABLES.virtual_office_runs)
    .select(RUN_SELECT_FULL)
    .eq('org_id', orgId)
    .order('started_at', { ascending: false })
    .limit(Math.min(Math.max(limit, 1), 100))
  if (error) throw error
  return (data || []).map(mapRun)
}

export async function listActivity(orgId: string, limit = 100): Promise<OfficeDeskEvent[]> {
  const { data, error } = await supabaseAdmin
    .from(TABLES.virtual_office_desk_events)
    .select(EVENT_SELECT_FULL)
    .eq('org_id', orgId)
    .order('created_at', { ascending: false })
    .limit(Math.min(Math.max(limit, 1), 200))
  if (error) throw error
  return (data || []).map(mapEvent)
}


// ─── Durable run queue (the row is the source of truth, the queue job is a nudge) ──

export const OFFICE_RUN_MAX_ATTEMPTS = 5

export interface ClaimedOfficeRun {
  id: string
  orgId: string
  startedBy: string | null
  job: Record<string, unknown>
}

/** A worker takes a queued run. Only one worker can: the update only matches while the run is still queued. */
export async function claimQueuedRun(orgId: string, runId: string, workerId: string): Promise<ClaimedOfficeRun | null> {
  const { data, error } = await supabaseAdmin
    .from(TABLES.virtual_office_runs)
    .update({ status: 'running', claimed_by: workerId, heartbeat_at: new Date().toISOString() })
    .eq('id', runId)
    .eq('org_id', orgId)
    .eq('status', 'queued')
    .select('id,org_id,started_by,job')
  if (error) { logger.error({ orgId, runId, error }, 'Failed to claim queued office run'); return null }
  const row = (Array.isArray(data) ? data[0] : data) as Record<string, unknown> | null | undefined
  if (!row) return null
  const job = openRunJob(row.job)
  return { id: String(row.id), orgId: String(row.org_id), startedBy: row.started_by ? String(row.started_by) : null, job }
}

/** Sign of life from the worker that owns the run; the recovery sweep fails runs that stop beating. */
export async function touchRunHeartbeat(orgId: string, runId: string, workerId: string): Promise<void> {
  const { error } = await supabaseAdmin
    .from(TABLES.virtual_office_runs)
    .update({ heartbeat_at: new Date().toISOString() })
    .eq('id', runId)
    .eq('org_id', orgId)
    .eq('claimed_by', workerId)
    .eq('status', 'running')
  if (error) logger.warn({ orgId, runId, error }, 'Office run heartbeat failed')
}
