import { runDueOfficeSchedules } from '@/services/virtual-office/office-schedules'
import { drainActive } from './shutdown-drain'
import { sweepExpiredFiles } from '@/services/workflow-files'
import { sweepExpiredStoreRows } from '@/services/data-stores'
import { runDueOfficeEventTriggers } from '@/services/virtual-office/office-event-triggers'
import { checkPlanLimit } from '@/lib/plan-limits'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { WorkflowDefinitionSchema } from '@/lib/validations'
import { validateWorkflowDAG } from './dag-validator'
import { createWorker, assertQueueReady, getJobStatus, requeue } from './queue-manager'
import { runWorkflowExecution, requestExecutionAbort } from './execution-engine'
import logger from '@/lib/logger'
import crypto from 'node:crypto'
import { startExecution, cancelExecution } from './execution-engine'
import { nextCronOccurrence } from './cron'
import { executionQueueFor, SUBWORKFLOW_QUEUE_NAMES } from './execution-queue-routing'
import { getOrgConcurrencyCeilingForProject, noteQueueDeferral, deadLetterExecution, incrementQueueRepublishCount, maxQueueRepublishAttempts, RECENT_QUEUE_DEFER_WINDOW_MS } from './execution-queue-fairness'
import { reconcilePendingAiBudgetSettlements } from './ai-budget'
import { autoReplayDeadLetters } from './dead-letter-auto-replay'
import { encodeSensitiveField, decodeSensitiveField } from './data-encryption'
import { runDueEventTriggers } from './event-trigger-poller'
import { emitExecutionTerminalEvent } from './event-emitter'

const QUEUE_NAME = 'executions'
const DEFAULT_CONCURRENCY = Math.min(50, Math.max(1, Number.parseInt(process.env.EXECUTION_WORKER_CONCURRENCY || '5', 10) || 5))
const SUBWORKFLOW_CONCURRENCY = Math.min(10, DEFAULT_CONCURRENCY)
const STARTED = Symbol.for('laylaflow.execution-worker.started')
const WORKER_ID = crypto.randomUUID()

/** Executions this worker holds a lease on right now. Used to hand them back on shutdown. */
const activeExecutionIds = new Set<string>()

export function activeExecutionCount(): number { return activeExecutionIds.size }
const HEARTBEAT_INTERVAL_MS = 10000
const DEFAULT_EXECUTION_TIMEOUT_MS = 300000
const AI_BUDGET_RECONCILIATION_INTERVAL_MS = Math.max(30_000, Number.parseInt(process.env.AI_BUDGET_RECONCILIATION_INTERVAL_MS || '60000', 10) || 60_000)

interface ExecutionJobData {
  executionId: string
  workflowId: string
  projectId: string
  userId?: string
  triggeredBy: string
  timeoutMs?: number
}

function isJobData(value: unknown): value is ExecutionJobData {
  if (typeof value !== 'object' || value === null) return false
  const job = value as Record<string, unknown>
  return typeof job.executionId === 'string'
    && typeof job.workflowId === 'string'
    && typeof job.projectId === 'string'
    && typeof job.triggeredBy === 'string'
}

/**
 * Migration 0101 cannot decrypt old trigger_data rows in SQL. Before reconciling
 * a reclaimed parent lease, repair missing child-link columns from the encrypted
 * trigger envelope using the application key. A row is repaired only when both
 * relationship values are present and any existing half-link agrees. Rows that
 * cannot be decrypted are left untouched; SQL recovery then fails closed.
 */
async function repairEncryptedSubworkflowParentLinks(projectId: string): Promise<number> {
  const pageSize = 500
  let lastId: string | null = null
  let repaired = 0

  while (true) {
    let query = supabaseAdmin
      .from(TABLES.executions)
      .select('id,trigger_data,parent_execution_id,parent_node_id')
      .eq('project_id', projectId)
      .or('parent_execution_id.is.null,parent_node_id.is.null')
      .order('id', { ascending: true })
      .limit(pageSize)
    if (lastId) query = query.gt('id', lastId)
    const { data, error } = await query

    if (error) throw new Error(`Could not inspect legacy sub-workflow links: ${error.message}`)
    const rows = data || []

    for (const row of rows) {
      let triggerData: unknown
      try {
        triggerData = decodeSensitiveField('executions', 'trigger_data', row.trigger_data)
      } catch (error) {
        logger.warn({ childExecutionId: row.id, error: error instanceof Error ? error.message : 'Decryption failed' }, 'Could not repair encrypted legacy sub-workflow link; recovery will fail closed')
        continue
      }
      if (!triggerData || typeof triggerData !== 'object' || Array.isArray(triggerData)) continue
      const envelope = triggerData as Record<string, unknown>
      const parentId = typeof envelope.parentExecutionId === 'string' ? envelope.parentExecutionId : ''
      const parentNodeId = typeof envelope.parentNodeId === 'string' ? envelope.parentNodeId : ''
      if (!parentId || !parentNodeId || parentId.length > 200 || parentNodeId.length > 200) continue

      if (row.parent_execution_id && row.parent_execution_id !== parentId) continue
      if (row.parent_node_id && row.parent_node_id !== parentNodeId) continue
      if (row.parent_execution_id === parentId && row.parent_node_id === parentNodeId) continue

      let updateQuery = supabaseAdmin
        .from(TABLES.executions)
        .update({ parent_execution_id: parentId, parent_node_id: parentNodeId })
        .eq('id', row.id)
        .eq('project_id', projectId)
      if (row.parent_execution_id === null) updateQuery = updateQuery.is('parent_execution_id', null)
      else updateQuery = updateQuery.eq('parent_execution_id', parentId)
      if (row.parent_node_id === null) updateQuery = updateQuery.is('parent_node_id', null)
      else updateQuery = updateQuery.eq('parent_node_id', parentNodeId)
      const { data: updated, error: updateError } = await updateQuery.select('id').maybeSingle()

      if (updateError) throw new Error(`Could not repair legacy sub-workflow link: ${updateError.message}`)
      if (updated?.id) repaired += 1
    }

    if (rows.length < pageSize) break
    lastId = String(rows[rows.length - 1].id)
  }

  return repaired
}

async function markExecutionFailed(executionId: string, message: string, workerId?: string): Promise<void> {
  const safeMessage = message.slice(0, 2000)
  let query = supabaseAdmin
    .from(TABLES.executions)
    .update({
      status: 'failed',
      error: encodeSensitiveField('executions', 'error', { message: safeMessage, code: 'WORKER_ERROR' }),
      finished_at: new Date().toISOString(),
      // A terminal failure must not retain a live-looking lease. When the
      // caller owns a running lease, this is cleared atomically with failure.
      worker_lease_id: null,
      worker_heartbeat_at: null,
    })
    .eq('id', executionId)

  // Before claiming, only fail a still-pending record. Once claimed, the
  // caller must prove lease ownership before changing a running execution.
  if (workerId) query = query.eq('status', 'running').eq('worker_lease_id', workerId)
  else query = query.eq('status', 'pending')
  const { error } = await query

  if (error) {
    logger.error({ executionId, error }, 'Failed to persist worker failure state')
    return
  }
  // Event subscriptions: worker-level failures (claim errors, invalid
  // snapshots, transport crashes) terminalize here rather than in the engine,
  // so subscribers still hear about them. Fire-and-forget; the sweep
  // backstops.
  void emitExecutionTerminalEvent({ executionId, status: 'failed' })
}


async function handleExecutionJob(job: { id: string; data: Record<string, unknown> }): Promise<void> {
  if (!isJobData(job.data)) {
    throw new Error('Invalid execution job payload')
  }

  const executionId = job.data.executionId
  const { data: execution, error: executionError } = await supabaseAdmin
    .from(TABLES.executions)
    .select('id, workflow_id, project_id, workflow_version, workflow_definition, status, trigger_data, parent_execution_id')
    .eq('id', executionId)
    .single()

  if (executionError) {
    logger.error({ executionId, error: executionError }, 'Execution record lookup failed before worker claim')
    throw new Error('Execution record lookup is temporarily unavailable')
  }
  if (!execution) {
    throw new Error(`Execution ${executionId} not found`)
  }

  // Queue payloads are transport data, not authoritative execution scope.
  // Refuse stale/mismatched jobs and use the persisted project below.
  if (String(execution.workflow_id) !== job.data.workflowId || String(execution.project_id) !== job.data.projectId) {
    throw new Error(`Execution ${executionId} does not match the queued workflow/project scope`)
  }

  if (['completed', 'failed', 'cancelled', 'timeout', 'waiting'].includes(String(execution.status))) {
    logger.info({ executionId, status: execution.status, jobId: job.id }, 'Skipping non-runnable execution job')
    return
  }

  // A nested child is only runnable while its parent is still active. This
  // guards a late queue delivery after parent cancellation/timeout; the
  // periodic tree reconciler remains the durable backstop for late inserts.
  if (typeof execution.parent_execution_id === 'string' && execution.parent_execution_id) {
    const { data: parent, error: parentError } = await supabaseAdmin
      .from(TABLES.executions)
      .select('status')
      .eq('id', execution.parent_execution_id)
      .eq('project_id', execution.project_id)
      .maybeSingle()
    if (parentError) {
      logger.error({ executionId, parentExecutionId: execution.parent_execution_id, error: parentError }, 'Could not verify parent state before child claim')
      throw new Error('Parent execution state is temporarily unavailable')
    }
    if (!parent || !['running', 'interrupted'].includes(String(parent.status))) {
      await cancelExecution(executionId)
      logger.info({ executionId, parentExecutionId: execution.parent_execution_id, parentStatus: parent?.status || 'missing' }, 'Skipped nested child whose parent is no longer running')
      return
    }
  }

  // Per-organization concurrency ceiling: resolve policy only for fresh
  // pending claims. A verified unlimited plan returns null; lookup failures
  // must defer the row instead of silently omitting the database ceiling.
  // Stale-lease recovery is not subject to a fresh-claim ceiling.
  let orgConcurrencyCeiling: number | null = null
  if (String(execution.status) === 'pending') {
    try {
      orgConcurrencyCeiling = await getOrgConcurrencyCeilingForProject(String(execution.project_id))
    } catch (policyError) {
      logger.error({ executionId, projectId: execution.project_id, error: policyError }, 'Execution policy unavailable; deferring pending execution')
      await noteQueueDeferral(executionId)
      return
    }
  }

  const { data: claimResult, error: claimError } = await supabaseAdmin.rpc('claim_execution', {
    p_execution_id: executionId,
    p_worker_id: WORKER_ID,
    p_stale_after_seconds: 90,
    ...(orgConcurrencyCeiling !== null ? { p_max_org_running: orgConcurrencyCeiling } : {}),
  })

  if (claimError) {
    // A transient database/RPC error is not proof that the execution failed.
    // Leave durable state intact so the queue/recovery path can retry safely.
    logger.error({ executionId, error: claimError }, 'Failed to claim execution for worker')
    throw claimError
  }
  if (!claimResult) {
    // Declined either because another worker holds a live lease or — for a
    // still-pending row — because the organization is at its concurrency
    // ceiling. Record the deferral so the recovery loop treats queue
    // backpressure as waiting for capacity, not as poison failures.
    if (String(execution.status) === 'pending') {
      await noteQueueDeferral(executionId)
    }
    logger.info({ executionId, jobId: job.id }, 'Execution claim declined; leaving pending for the recovery cycle')
    return
  }

  // Migration 0101 could not SQL-backfill rows already encrypted before its
  // deployment. Only scan legacy child links when this parent has an in-flight
  // sub-workflow node; ordinary recovery must not enumerate the project tree.
  const { data: runningSubworkflow, error: subworkflowLookupError } = await supabaseAdmin
    .from('node_executions')
    .select('id')
    .eq('execution_id', executionId)
    .eq('status', 'running')
    .eq('node_type', 'sub_workflow')
    .limit(1)
    .maybeSingle()
  if (subworkflowLookupError) throw new Error(`Could not inspect in-flight sub-workflow node: ${subworkflowLookupError.message}`)
  if (runningSubworkflow) {
    const repairedParentLinks = await repairEncryptedSubworkflowParentLinks(String(execution.project_id))
    if (repairedParentLinks > 0) {
      logger.info({ executionId, repairedParentLinks }, 'Repaired encrypted legacy sub-workflow links before lease recovery')
    }
  }

  // Reconcile the recovered lease transactionally. If a node was in flight,
  // its external side effect may have happened; fail with an explicit unknown
  // outcome rather than retrying it. With no in-flight node, the engine resumes
  // from durable success/skipped checkpoints.
  const { data: reconciliation, error: reconciliationError } = await supabaseAdmin.rpc('reconcile_stale_execution', {
    p_execution_id: executionId,
    p_worker_id: WORKER_ID,
  })
  if (reconciliationError) {
    logger.error({ executionId, error: reconciliationError }, 'Failed to reconcile reclaimed execution lease')
    throw reconciliationError
  }
  if (reconciliation === 'ambiguous_failed') {
    logger.warn({ executionId }, 'Failed stale execution with an ambiguous in-flight node outcome; no automatic side-effect retry')
    return
  }
  if (reconciliation === 'lease_lost') {
    logger.warn({ executionId }, 'Execution lease was lost before stale recovery reconciliation')
    return
  }
  if (reconciliation !== 'safe_to_resume') {
    throw new Error(`Unexpected stale execution reconciliation result: ${String(reconciliation)}`)
  }

  // Validate only after obtaining the lease and reconciling crash state. Doing
  // this before claim left stale running executions with corrupt/missing
  // snapshots permanently running because the pre-claim failure guard only
  // permits pending rows to be failed.
  const workflowDefinition = execution.workflow_definition
  if (!workflowDefinition) {
    await markExecutionFailed(executionId, 'Execution does not contain a workflow snapshot', WORKER_ID)
    throw new Error(`Execution ${executionId} does not contain a workflow snapshot`)
  }

  const parsed = WorkflowDefinitionSchema.safeParse(workflowDefinition)
  if (!parsed.success) {
    await markExecutionFailed(executionId, 'Stored workflow definition is invalid', WORKER_ID)
    throw new Error('Stored workflow definition is invalid')
  }

  const validation = validateWorkflowDAG(parsed.data as import('@/lib/types').WorkflowDefinition)
  if (!validation.isValid) {
    const message = validation.errors.join('; ') || 'Workflow validation failed'
    await markExecutionFailed(executionId, message, WORKER_ID)
    throw new Error(message)
  }

  activeExecutionIds.add(executionId)
  let heartbeatInFlight = false
  let heartbeatLost = false
  const heartbeat = setInterval(() => {
    if (heartbeatInFlight || heartbeatLost) return
    heartbeatInFlight = true
    void (async () => {
      try {
        const { data, error } = await supabaseAdmin.rpc('heartbeat_execution', {
          p_execution_id: executionId,
          p_worker_id: WORKER_ID,
        })
        // Supabase/PostgREST reports most RPC failures in the resolved `error`
        // field, not as rejected promises. A false result also means this
        // worker no longer owns the lease. Fail closed: stop further node work
        // and let the guarded failure update persist only if we still own it.
        if (error || data !== true) {
          heartbeatLost = true
          if (error) logger.error({ executionId, error }, 'Execution heartbeat RPC failed; aborting execution')
          else logger.warn({ executionId }, 'Execution lease heartbeat rejected; aborting stale worker')
          requestExecutionAbort(executionId)
        }
      } catch (error) {
        heartbeatLost = true
        logger.error({ executionId, error }, 'Execution heartbeat threw; aborting execution')
        requestExecutionAbort(executionId)
      } finally {
        heartbeatInFlight = false
      }
    })()
  }, HEARTBEAT_INTERVAL_MS)

  try {
    // The DB-sourced trigger_data is sealed at rest; the queue payload is
    // plaintext transport data and deliberately carries no trigger data (it
    // would sit unencrypted in Redis), so the persisted value is the only source.
    const persistedTriggerData = decodeSensitiveField('executions', 'trigger_data', execution.trigger_data)
    await runWorkflowExecution(
      executionId,
      parsed.data as import('@/lib/types').WorkflowDefinition,
      (persistedTriggerData || {}) as Record<string, unknown>,
      typeof job.data.timeoutMs === 'number' ? job.data.timeoutMs : undefined,
      String(execution.project_id),
      WORKER_ID,
    )
    if (heartbeatLost) {
      throw new Error('Execution aborted because the worker could not confirm lease ownership')
    }
  } catch (error) {
    // A thrown engine error is not proof that the workflow's last node failed.
    // It may be a transient read/write error after an external provider has
    // already completed but before its node-success checkpoint was committed.
    // Marking the whole execution failed here would hide that in-flight node
    // from reconcile_stale_execution and lose the explicit unknown-outcome
    // classification. Preserve durable state; after lease release, recovery
    // either resumes from committed checkpoints or fails closed on an
    // ambiguous in-flight node. Deterministic node failures are persisted by
    // fail_node_and_execution inside the engine and do not reach this catch.
    const message = error instanceof Error ? error.message : 'Workflow execution failed'
    logger.error({
      executionId,
      heartbeatLost,
      error: message,
    }, 'Workflow engine interrupted; preserving state for checkpoint reconciliation')
    throw error
  } finally {
    clearInterval(heartbeat)
    activeExecutionIds.delete(executionId)
    const { error: releaseError } = await supabaseAdmin.rpc('release_execution_lease', {
      p_execution_id: executionId,
      p_worker_id: WORKER_ID,
    })
    if (releaseError) logger.error({ executionId, error: releaseError }, 'Failed to release execution lease')
  }
}


const SCHEDULE_SCAN_INTERVAL_MS = 30_000
// Policy grace window (Phase 2 scheduling semantics): an occurrence claimed
// within this window of its due time is considered on time. Beyond it, a
// schedule with missed_run_policy='skip_next' advances without running.
// The default 'run_latest' preserves the pre-existing behavior: the claimed
// occurrence still gets its single catch-up run.
const SCHEDULE_MISSED_RUN_GRACE_MS = 120_000
// Active execution statuses used for overlap_policy='skip_if_running'. Mirrors
// the engine's own active set (see execution-engine cancel/reconcile queries).
const SCHEDULE_ACTIVE_EXECUTION_STATUSES = ['pending', 'running', 'interrupted', 'waiting'] as const
let scheduleTimer: NodeJS.Timeout | null = null

async function runDueSchedules(): Promise<void> {
  const { data, error } = await supabaseAdmin.rpc('claim_due_schedules', { p_limit: 50 })
  if (error) { logger.error({ error }, 'Schedule claim failed'); return }
  for (const schedule of data || []) {
    const scheduleId = String(schedule.id)
    const orgId = String(schedule.org_id)
    const claimToken = String(schedule.claim_token || '')
    const scheduledFor = String(schedule.scheduled_for || schedule.last_run_at || new Date().toISOString())
    try {
      const { data: wf, error: workflowLookupError } = await supabaseAdmin.from(TABLES.workflows)
        .select('id,project_id,is_active,definition,version,published_definition,published_version')
        .eq('id', schedule.workflow_id).maybeSingle()
      // A transient lookup failure is not evidence that the workflow was
      // deleted or deactivated. Throw into the claim retry path; otherwise the
      // scheduler would advance next_run_at and silently discard this run.
      if (workflowLookupError) throw workflowLookupError
      const projectResult = wf ? await supabaseAdmin.from(TABLES.projects)
        .select('id,org_id')
        .eq('id', wf.project_id)
        .eq('org_id', orgId)
        .maybeSingle() : { data: null, error: null }
      if (projectResult.error) throw projectResult.error
      const project = projectResult.data
      const next = nextCronOccurrence(String(schedule.cron), String(schedule.timezone || 'UTC'), new Date(Math.max(Date.now(), Date.parse(scheduledFor) + 1)))
      // Production serves the published snapshot, so only activity gates the
      // occurrence — a draft edit that fails validation cannot silence a live
      // schedule.
      if (!wf || !project || !wf.is_active) {
        logger.warn({ scheduleId, workflowId: schedule.workflow_id }, 'Skipped inactive scheduled workflow')
        const { error: skippedScheduleUpdateError } = await supabaseAdmin.from(TABLES.workflow_schedules).update({
          next_run_at: next.toISOString(), schedule_claimed_at: null, schedule_claimed_for: null,
          schedule_claim_token: null, updated_at: new Date().toISOString(),
        }).eq('id', scheduleId).eq('org_id', orgId).eq('schedule_claim_token', claimToken)
        if (skippedScheduleUpdateError) throw skippedScheduleUpdateError
        continue
      }
      // Missed-run policy (Phase 2 scheduling semantics): when the claimed
      // occurrence is older than the grace window, a schedule configured with
      // missed_run_policy='skip_next' advances without running it. The default
      // 'run_latest' keeps the catch-up run below.
      const missedRunPolicy = String((schedule as Record<string, unknown>).missed_run_policy || 'run_latest')
      const overlapPolicy = String((schedule as Record<string, unknown>).overlap_policy || 'allow')
      if (missedRunPolicy === 'skip_next' && Date.now() - Date.parse(scheduledFor) > SCHEDULE_MISSED_RUN_GRACE_MS) {
        logger.info({ scheduleId, scheduledFor, missedRunPolicy }, 'Scheduled occurrence skipped: missed-run policy skip_next and occurrence beyond grace window')
        const { error: missedRunSkipError } = await supabaseAdmin.from(TABLES.workflow_schedules).update({
          next_run_at: next.toISOString(), schedule_claimed_at: null, schedule_claimed_for: null,
          schedule_claim_token: null, updated_at: new Date().toISOString(),
        }).eq('id', scheduleId).eq('org_id', orgId).eq('schedule_claim_token', claimToken)
        if (missedRunSkipError) throw missedRunSkipError
        continue
      }
      // Plan run limit: over the monthly cap, this occurrence is skipped (not retried) and the schedule moves on.
      let overLimit: string | null = null
      let quotaRetryAt: Date | null = null
      try {
        const planCheck = await checkPlanLimit(orgId)
        if (!planCheck.allowed) overLimit = planCheck.reason ?? 'Plan run limit reached'
      } catch (planError) {
        logger.error({ planError, scheduleId }, 'Plan limit verification failed; deferring the schedule')
        quotaRetryAt = new Date(Date.now() + 60_000)
      }
      if (overLimit || quotaRetryAt) {
        const retryAt = quotaRetryAt ?? next
        logger.warn({ scheduleId, workflowId: schedule.workflow_id, retryAt: retryAt.toISOString() }, quotaRetryAt
          ? 'Scheduled run deferred because plan quota could not be verified'
          : 'Scheduled run skipped because the plan run limit was reached')
        const { error: limitScheduleUpdateError } = await supabaseAdmin.from(TABLES.workflow_schedules).update({
          next_run_at: retryAt.toISOString(), schedule_claimed_at: null, schedule_claimed_for: null,
          schedule_claim_token: null, updated_at: new Date().toISOString(),
        }).eq('id', scheduleId).eq('org_id', orgId).eq('schedule_claim_token', claimToken)
        if (limitScheduleUpdateError) throw limitScheduleUpdateError
        continue
      }
      // Overlap policy (Phase 2 scheduling semantics): 'skip_if_running' discards
      // this occurrence while an active scheduled execution of the same workflow
      // exists (pending/running/interrupted/waiting — the engine's active set).
      // The default 'allow' preserves the pre-existing overlapping behavior.
      if (overlapPolicy === 'skip_if_running') {
        const { data: activeRuns, error: activeRunsError } = await supabaseAdmin.from(TABLES.executions)
          .select('id')
          .eq('workflow_id', String(wf.id))
          .eq('triggered_by', 'schedule')
          .in('status', [...SCHEDULE_ACTIVE_EXECUTION_STATUSES])
        if (activeRunsError) throw activeRunsError
        if (activeRuns && activeRuns.length > 0) {
          logger.info({ scheduleId, scheduledFor, overlapPolicy }, 'Scheduled occurrence skipped: overlap policy skip_if_running and an active scheduled execution exists')
          const { error: overlapSkipError } = await supabaseAdmin.from(TABLES.workflow_schedules).update({
            next_run_at: next.toISOString(), schedule_claimed_at: null, schedule_claimed_for: null,
            schedule_claim_token: null, updated_at: new Date().toISOString(),
          }).eq('id', scheduleId).eq('org_id', orgId).eq('schedule_claim_token', claimToken)
          if (overlapSkipError) throw overlapSkipError
          continue
        }
      }
      const scheduleRunKey = `schedule:${scheduleId}:${new Date(scheduledFor).toISOString()}`
      const executionId = await startExecution({
        workflowId: String(wf.id), projectId: String(wf.project_id), triggeredBy: 'schedule',
        triggerData: { scheduleId, scheduledAt: scheduledFor }, background: true,
        workflowDefinition: ((wf.published_definition ?? wf.definition) as import('@/lib/types').WorkflowDefinition),
        workflowVersion: Number(wf.published_version ?? (wf.version || 1)), requireActive: true, scheduleRunKey,
      })
      const { error: scheduleCommitError } = await supabaseAdmin.from(TABLES.workflow_schedules).update({
        next_run_at: next.toISOString(), last_run_at: scheduledFor, schedule_claimed_at: null,
        schedule_claimed_for: null, schedule_claim_token: null, updated_at: new Date().toISOString(),
      }).eq('id', scheduleId).eq('org_id', orgId).eq('schedule_claim_token', claimToken)
      if (scheduleCommitError) throw scheduleCommitError
      logger.info({ scheduleId, executionId, scheduledFor }, 'Scheduled workflow enqueued')
    } catch (scheduleError) {
      // Do not advance next_run_at when execution persistence/enqueue fails.
      // The occurrence is idempotent by scheduleRunKey, and claim_due_schedules
      // reclaims abandoned claims after five minutes. Advancing here silently
      // discarded a due occurrence on transient database/provider errors.
      // Keep the claim/token intact for bounded retry instead of immediately
      // spinning or consuming the occurrence.
      logger.error({ scheduleId, scheduledFor, claimToken, error: scheduleError }, 'Scheduled workflow failed; preserving occurrence for claim-timeout retry')
    }
  }
}

const PENDING_EXECUTION_RECOVERY_INTERVAL_MS = 60_000
// Durable delay waits (work package 2.2) become due on minute scales; a 30s
// sweep granularity bounds resume latency without scanning hot paths.
const WAIT_RESUME_SCAN_INTERVAL_MS = 30_000
const WAIT_RESUME_BATCH_LIMIT = 25
// Event triggers (polling) sweep on the same 30s cadence as schedules; the
// claim RPC itself bounds the batch. Engine lives in event-trigger-poller.ts.
const EVENT_TRIGGER_SWEEP_INTERVAL_MS = 30_000
const PENDING_EXECUTION_RECOVERY_MIN_AGE_MS = 15_000
// Keep this aligned with claim_execution's default lease age. A running record
// with an expired heartbeat may need to be resumed from durable node checkpoints.
const STALE_RUNNING_EXECUTION_LEASE_MS = 120_000
const PENDING_EXECUTION_RECOVERY_BATCH = 100
let pendingRecoveryTimer: NodeJS.Timeout | null = null
let waitResumeTimer: NodeJS.Timeout | null = null
let eventTriggerTimer: NodeJS.Timeout | null = null
// The Virtual Office event sweep rides the same 30s cadence on its own timer, so each
// sweep can be cleared alone and the event-trigger interval keeps its contracted shape.
let officeEventTimer: NodeJS.Timeout | null = null
let pendingRecoveryInFlight = false
let aiBudgetReconciliationTimer: NodeJS.Timeout | null = null
let fileSweepTimer: NodeJS.Timeout | null = null
const FILE_SWEEP_INTERVAL_MS = 60 * 60 * 1000
let aiBudgetReconciliationInFlight = false

async function recoverPendingExecutions(): Promise<void> {
  // Overlapping scans would double-count republish attempts; the bounded
  // poison handling below relies on one scan at a time (same guard pattern
  // as the AI budget reconciliation sweep).
  if (pendingRecoveryInFlight) return
  pendingRecoveryInFlight = true
  try {
  const cutoff = new Date(Date.now() - PENDING_EXECUTION_RECOVERY_MIN_AGE_MS).toISOString()
  const { data, error } = await supabaseAdmin
    .from(TABLES.executions)
    .select('id, workflow_id, project_id, created_by, triggered_by, trigger_data, timeout_ms, queue_republish_count, queue_deferred_at, source_webhook_id, status')
    .eq('status', 'pending')
    .lt('created_at', cutoff)
    .order('created_at', { ascending: true })
    .limit(PENDING_EXECUTION_RECOVERY_BATCH)

  if (error) {
    logger.error({ error }, 'Pending execution recovery scan failed')
    return
  }

  // A webhook execution with an idempotency reservation must not be
  // republished until the reservation has crossed the durable queued state.
  // The normal enqueue path already enforces this; this batch check preserves
  // the same ordering during crash recovery. Rows without a ledger record are
  // allowed because some providers do not expose a stable delivery identity.
  const webhookRecoveryIds = (data || [])
    .filter((execution) => String(execution.triggered_by || 'manual') === 'webhook'
      && typeof execution.source_webhook_id === 'string'
      && execution.source_webhook_id.length > 0)
    .map((execution) => String(execution.id))
  const webhookDeliveryByExecution = new Map<string, { webhookId: string; status: string }>()
  const ambiguousWebhookDeliveryIds = new Set<string>()
  let webhookDeliveryLookupFailed = false
  if (webhookRecoveryIds.length > 0) {
    // Reservations begin with execution_id=NULL and reservation_token=<execution id>.
    // Query both columns: otherwise a crash after execution persistence but before
    // attach_webhook_delivery would look like "no ledger row" and be republished.
    const [attachedLookup, reservationLookup] = await Promise.all([
      supabaseAdmin.from('webhook_deliveries')
        .select('webhook_id, idempotency_key, execution_id, reservation_token, status')
        .in('execution_id', webhookRecoveryIds),
      supabaseAdmin.from('webhook_deliveries')
        .select('webhook_id, idempotency_key, execution_id, reservation_token, status')
        .in('reservation_token', webhookRecoveryIds),
    ])
    // Repair the crash window where execution persistence succeeded but
    // attach_webhook_delivery never ran. The reservation token is the
    // preallocated execution ID, so only attach when that exact durable
    // execution is still pending and belongs to this webhook. This prevents
    // stale reservation reclaim from orphaning an execution that already exists.
    if (!attachedLookup.error && !reservationLookup.error) {
      const executionsById = new Map((data || []).map((execution) => [String(execution.id), execution]))
      for (const row of reservationLookup.data || []) {
        const reservationToken = typeof row.reservation_token === 'string' ? row.reservation_token : ''
        if (!reservationToken || !webhookRecoveryIds.includes(reservationToken) || String(row.status) !== 'pending') continue
        // A previous recovery attempt may have attached the execution and then
        // crashed before finalizing the reservation. In that case attach is
        // already complete; retry only the idempotent queued-state transition.
        if (row.execution_id !== null && String(row.execution_id) !== reservationToken) continue
        const execution = executionsById.get(reservationToken)
        if (!execution || String(execution.status) !== 'pending'
          || String(execution.source_webhook_id || '') !== String(row.webhook_id)) continue

        if (row.execution_id === null) {
          const { data: attached, error: attachError } = await supabaseAdmin.rpc('attach_webhook_delivery', {
            p_webhook_id: String(row.webhook_id),
            p_idempotency_key: String(row.idempotency_key),
            p_execution_id: reservationToken,
          })
          if (attachError || attached !== true) {
            logger.warn({
              webhookId: row.webhook_id,
              executionId: reservationToken,
              attachError,
            }, 'Unable to attach recovered webhook reservation; deferring execution')
            continue
          }
        }

        const { data: finished, error: finishError } = await supabaseAdmin.rpc('finish_webhook_delivery', {
          p_webhook_id: String(row.webhook_id),
          p_idempotency_key: String(row.idempotency_key),
          p_reservation_token: reservationToken,
          p_status: 'queued',
        })
        if (finishError || finished !== true) {
          logger.warn({
            webhookId: row.webhook_id,
            executionId: reservationToken,
            finishError,
          }, 'Recovered webhook reservation is attached but not finalized; deferring execution')
          continue
        }

        // Keep this scan's in-memory ledger snapshot consistent with the
        // successful atomic RPC sequence so the normal queued-state gate can
        // safely permit recovery below.
        row.execution_id = reservationToken
        row.status = 'queued'
      }
    }

    if (attachedLookup.error || reservationLookup.error) {
      webhookDeliveryLookupFailed = true
      logger.error({
        attachedError: attachedLookup.error,
        reservationError: reservationLookup.error,
        count: webhookRecoveryIds.length,
      }, 'Webhook delivery ledger lookup failed; deferring pending webhook execution recovery')
    } else {
      const seenLedgerRows = new Set<string>()
      for (const row of [...(attachedLookup.data || []), ...(reservationLookup.data || [])]) {
        const rowKey = `${String(row.webhook_id)}:${String(row.idempotency_key)}`
        if (seenLedgerRows.has(rowKey)) continue
        seenLedgerRows.add(rowKey)
        const delivery = {
          webhookId: String(row.webhook_id),
          status: String(row.status || ''),
        }
        // An attached reservation normally has both values. An unattached one
        // has only reservation_token; map either value to the owning execution.
        for (const candidate of new Set([row.execution_id, row.reservation_token])) {
          if (typeof candidate !== 'string' || !candidate) continue
          if (webhookDeliveryByExecution.has(candidate)) {
            ambiguousWebhookDeliveryIds.add(candidate)
            webhookDeliveryByExecution.delete(candidate)
            continue
          }
          if (!ambiguousWebhookDeliveryIds.has(candidate)) {
            webhookDeliveryByExecution.set(candidate, delivery)
          }
        }
      }
    }
  }

  let recovered = 0
  let deadLettered = 0
  for (const execution of data || []) {
    const executionId = String(execution.id)
    const triggeredBy = String(execution.triggered_by || 'manual')
    const sourceWebhookId = typeof execution.source_webhook_id === 'string' ? execution.source_webhook_id : ''
    if (triggeredBy === 'webhook' && sourceWebhookId) {
      const delivery = webhookDeliveryByExecution.get(executionId)
      const blocked = webhookDeliveryLookupFailed
        || ambiguousWebhookDeliveryIds.has(executionId)
        || Boolean(delivery && (delivery.webhookId !== sourceWebhookId || delivery.status !== 'queued'))
      if (blocked) {
        logger.warn({
          executionId,
          sourceWebhookId,
          deliveryStatus: delivery?.status || 'unknown',
          lookupFailed: webhookDeliveryLookupFailed,
        }, 'Deferring pending webhook execution recovery until its delivery reservation is queued')
        continue
      }
    }
    const triggerData = (decodeSensitiveField('executions', 'trigger_data', execution.trigger_data) || {}) as Record<string, unknown>
    const jobData = {
      executionId,
      workflowId: String(execution.workflow_id),
      projectId: String(execution.project_id),
      userId: execution.created_by ? String(execution.created_by) : undefined,
      triggeredBy,
      timeoutMs: Number.isSafeInteger(Number(execution.timeout_ms)) ? Number(execution.timeout_ms) : DEFAULT_EXECUTION_TIMEOUT_MS,
    }

    // Poison-job handling (Phase 2 queue reliability): a pending row that
    // has cycled through this loop more than the republish limit without
    // ever being claimed is terminally dead-lettered instead of retried
    // forever. A recent ceiling deferral is backpressure, not failure:
    // those cycles are neither counted nor allowed to dead-letter an
    // execution that is merely waiting for organization capacity.
    const republishCount = Number(execution.queue_republish_count ?? 0)
    const deferredAtMs = execution.queue_deferred_at ? Date.parse(String(execution.queue_deferred_at)) : NaN
    const recentlyDeferred = Number.isFinite(deferredAtMs) && Date.now() - deferredAtMs < RECENT_QUEUE_DEFER_WINDOW_MS

    try {
      const existingJob = await getJobStatus(executionId)
      if (existingJob?.status === 'active' || existingJob?.status === 'waiting' || existingJob?.status === 'delayed') continue
      if (!recentlyDeferred && republishCount >= maxQueueRepublishAttempts()) {
        if (await deadLetterExecution(executionId)) {
          deadLettered += 1
          logger.warn({ executionId, republishCount }, 'Dead-lettered a pending execution that exhausted its queue republish attempts')
        }
        continue
      }
      await requeue(executionQueueFor(triggeredBy, triggerData), executionId, jobData)
      recovered += 1
      if (!recentlyDeferred) {
        await incrementQueueRepublishCount(executionId, republishCount)
      }
    } catch (recoveryError) {
      logger.error({ executionId, error: recoveryError }, 'Failed to requeue pending execution')
    }
  }

  if (recovered > 0) logger.info({ recovered }, 'Recovered pending executions')
  if (deadLettered > 0) logger.warn({ deadLettered }, 'Dead-lettered pending executions after bounded queue republish retries')

  // Queue retries alone are not sufficient: BullMQ may have already marked a
  // job failed/completed when the process died after the database claim. Scan
  // stale durable `running` records independently so they cannot remain stuck
  // forever. The recovery job has a distinct deterministic ID, so it does not
  // collide with an old completed/failed job for the original execution ID.
  const staleCutoff = new Date(Date.now() - STALE_RUNNING_EXECUTION_LEASE_MS).toISOString()
  const { data: staleExecutions, error: staleScanError } = await supabaseAdmin
    .from(TABLES.executions)
    .select('id, workflow_id, project_id, created_by, triggered_by, trigger_data, timeout_ms, worker_heartbeat_at, started_at')
    .eq('status', 'running')
    .lt('started_at', staleCutoff)
    .or(`worker_heartbeat_at.is.null,worker_heartbeat_at.lt.${staleCutoff}`)
    .order('started_at', { ascending: true })
    .limit(PENDING_EXECUTION_RECOVERY_BATCH)

  if (staleScanError) {
    logger.error({ error: staleScanError }, 'Stale running execution recovery scan failed')
    return
  }

  let staleRequeued = 0
  for (const execution of staleExecutions || []) {
    const executionId = String(execution.id)
    const heartbeatOrStart = execution.worker_heartbeat_at || execution.started_at
    const staleMarker = Number.isFinite(Date.parse(String(heartbeatOrStart)))
      ? Date.parse(String(heartbeatOrStart))
      : Date.parse(String(execution.started_at || staleCutoff))
    const recoveryJobId = `recovery-${executionId}-${Math.max(0, staleMarker)}`
    const triggeredBy = String(execution.triggered_by || 'manual')
    const triggerData = (decodeSensitiveField('executions', 'trigger_data', execution.trigger_data) || {}) as Record<string, unknown>
    const jobData = {
      executionId,
      workflowId: String(execution.workflow_id),
      projectId: String(execution.project_id),
      userId: execution.created_by ? String(execution.created_by) : undefined,
      triggeredBy,
      timeoutMs: Number.isSafeInteger(Number(execution.timeout_ms)) ? Number(execution.timeout_ms) : DEFAULT_EXECUTION_TIMEOUT_MS,
    }

    try {
      const existingJob = await getJobStatus(recoveryJobId)
      if (existingJob?.status === 'active' || existingJob?.status === 'pending' || existingJob?.status === 'waiting' || existingJob?.status === 'delayed') continue
      await requeue(executionQueueFor(triggeredBy, triggerData), recoveryJobId, jobData)
      staleRequeued += 1
    } catch (recoveryError) {
      logger.error({ executionId, recoveryJobId, error: recoveryError }, 'Failed to requeue stale running execution')
    }
  }

  if (staleRequeued > 0) logger.warn({ staleRequeued, staleCutoff }, 'Requeued stale running executions for lease-safe recovery')
  } finally {
    pendingRecoveryInFlight = false
  }
}

/**
 * Durable delay waits (work package 2.2): the sweep claims due waiting
 * executions (wait_kind 'delay', resume_at <= now) through the transactional
 * skip-locked RPC — which completes the wait node's checkpoint row with its
 * recorded output, clears the wait fields and flips the execution to
 * 'pending' — and republishes each resumed execution through the standard
 * queue pipeline with a deterministic per-wait job id, so checkpoint replay
 * skips the slept delay exactly like any other completed step.
 */
async function resumeDueDelayWaits(): Promise<void> {
  const { data: resumed, error } = await supabaseAdmin.rpc('resume_due_delay_waits', { p_limit: WAIT_RESUME_BATCH_LIMIT })
  if (error) {
    logger.error({ error }, 'Due delay-wait resume sweep failed')
    return
  }
  let resumedCount = 0
  for (const execution of Array.isArray(resumed) ? resumed : []) {
    const executionId = String(execution.id)
    const triggeredBy = String(execution.triggered_by || 'manual')
    const triggerData = (decodeSensitiveField('executions', 'trigger_data', execution.trigger_data) || {}) as Record<string, unknown>
    const resumeAtMs = Number.isFinite(Date.parse(String(execution.resume_at))) ? Date.parse(String(execution.resume_at)) : 0
    // One deterministic job per (execution, wait) so a repeated sweep cannot
    // double-enqueue the same resumed run and an old completed job for the
    // same execution never collides.
    const resumeJobId = `wait-resume-${executionId}-${resumeAtMs}`
    const jobData = {
      executionId,
      workflowId: String(execution.workflow_id),
      projectId: String(execution.project_id),
      userId: execution.created_by ? String(execution.created_by) : undefined,
      triggeredBy,
      timeoutMs: Number.isSafeInteger(Number(execution.timeout_ms)) ? Number(execution.timeout_ms) : DEFAULT_EXECUTION_TIMEOUT_MS,
    }
    try {
      const existingJob = await getJobStatus(resumeJobId)
      if (existingJob?.status === 'active' || existingJob?.status === 'pending' || existingJob?.status === 'waiting' || existingJob?.status === 'delayed') continue
      await requeue(executionQueueFor(triggeredBy, triggerData), resumeJobId, jobData)
      resumedCount += 1
    } catch (resumeError) {
      logger.error({ executionId, resumeJobId, error: resumeError }, 'Failed to requeue a resumed delay-wait execution')
    }
  }
  if (resumedCount > 0) logger.info({ resumedCount }, 'Resumed due durable delay waits')
}

/**
 * Durable iterator waits ("Run once per item" over thousands of records): the
 * sweep claims due waiting executions (wait_kind 'iterator', resume_at <= now)
 * through the transactional skip-locked RPC — which clears the wait fields and
 * flips the execution to 'pending' WITHOUT completing the looping step's
 * checkpoint — and republishes each through the standard queue pipeline with a
 * deterministic per-wait job id. The engine then re-enters the step and the
 * durable loop continues from its recorded cursor (see iterator-run.ts).
 */
async function resumeDueIteratorWaits(): Promise<void> {
  const { data: resumed, error } = await supabaseAdmin.rpc('resume_due_iterator_waits', { p_limit: WAIT_RESUME_BATCH_LIMIT })
  if (error) {
    logger.error({ error }, 'Due iterator-wait resume sweep failed')
    return
  }
  let resumedCount = 0
  for (const execution of Array.isArray(resumed) ? resumed : []) {
    const executionId = String(execution.id)
    const triggeredBy = String(execution.triggered_by || 'manual')
    const triggerData = (decodeSensitiveField('executions', 'trigger_data', execution.trigger_data) || {}) as Record<string, unknown>
    const resumeAtMs = Number.isFinite(Date.parse(String(execution.resume_at))) ? Date.parse(String(execution.resume_at)) : 0
    // Distinct job-id prefix from the delay sweep: the same execution can never
    // hold both waits, but the prefixes keep their histories separable.
    const resumeJobId = `iterator-resume-${executionId}-${resumeAtMs}`
    const jobData = {
      executionId,
      workflowId: String(execution.workflow_id),
      projectId: String(execution.project_id),
      userId: execution.created_by ? String(execution.created_by) : undefined,
      triggeredBy,
      timeoutMs: Number.isSafeInteger(Number(execution.timeout_ms)) ? Number(execution.timeout_ms) : DEFAULT_EXECUTION_TIMEOUT_MS,
    }
    try {
      const existingJob = await getJobStatus(resumeJobId)
      if (existingJob?.status === 'active' || existingJob?.status === 'pending' || existingJob?.status === 'waiting' || existingJob?.status === 'delayed') continue
      await requeue(executionQueueFor(triggeredBy, triggerData), resumeJobId, jobData)
      resumedCount += 1
    } catch (resumeError) {
      logger.error({ executionId, resumeJobId, error: resumeError }, 'Failed to requeue a resumed iterator-wait execution')
    }
  }
  if (resumedCount > 0) logger.info({ resumedCount }, 'Resumed due durable iterator waits')
}

async function runAiBudgetReconciliationSweep(): Promise<void> {
  if (aiBudgetReconciliationInFlight) return
  aiBudgetReconciliationInFlight = true
  try {
    const summary = await reconcilePendingAiBudgetSettlements()
    if (summary.reconciled > 0 || summary.failed > 0 || summary.awaitingCheckpoint > 0) {
      logger.info(summary, 'Workflow AI budget reconciliation sweep finished')
    }
  } catch (error) {
    logger.error({ error }, 'Workflow AI budget reconciliation sweep failed')
  } finally {
    aiBudgetReconciliationInFlight = false
  }
}

export async function startExecutionWorker(): Promise<void> {
  const globalState = globalThis as typeof globalThis & { [STARTED]?: Promise<void> }
  if (globalState[STARTED]) return globalState[STARTED]

  const startup = (async () => {
    if (process.env.NODE_ENV === 'production' && !process.env.REDIS_URL) {
      throw new Error('REDIS_URL is required in production for durable execution workers')
    }

    await assertQueueReady()
    await createWorker(QUEUE_NAME, handleExecutionJob, { concurrency: DEFAULT_CONCURRENCY })
    // Child workflow workers use one queue per nesting depth. A parent waits
    // only on a deeper lane, so nested executions cannot consume every worker
    // that is needed to run their children.
    for (const queueName of SUBWORKFLOW_QUEUE_NAMES) {
      await createWorker(queueName, handleExecutionJob, { concurrency: SUBWORKFLOW_CONCURRENCY })
    }
    await recoverPendingExecutions()
    await resumeDueDelayWaits()
    await resumeDueIteratorWaits()
    await runDueSchedules()
    await runDueOfficeSchedules()
    await runDueEventTriggers()
    await runDueOfficeEventTriggers()
    void runAiBudgetReconciliationSweep()
    scheduleTimer = setInterval(() => { void runDueSchedules(); void runDueOfficeSchedules() }, SCHEDULE_SCAN_INTERVAL_MS)
    pendingRecoveryTimer = setInterval(() => { void autoReplayDeadLetters().finally(() => recoverPendingExecutions()) }, PENDING_EXECUTION_RECOVERY_INTERVAL_MS)
    waitResumeTimer = setInterval(() => { void resumeDueDelayWaits(); void resumeDueIteratorWaits() }, WAIT_RESUME_SCAN_INTERVAL_MS)
    eventTriggerTimer = setInterval(() => { void runDueEventTriggers() }, EVENT_TRIGGER_SWEEP_INTERVAL_MS)
    officeEventTimer = setInterval(() => { void runDueOfficeEventTriggers() }, EVENT_TRIGGER_SWEEP_INTERVAL_MS)
    aiBudgetReconciliationTimer = setInterval(() => { void runAiBudgetReconciliationSweep() }, AI_BUDGET_RECONCILIATION_INTERVAL_MS)
    void sweepExpiredFiles().catch(error => logger.warn({ error }, 'Expired file sweep failed'))
    void sweepExpiredStoreRows().catch(error => logger.warn({ error }, 'Expired data store row sweep failed'))
    fileSweepTimer = setInterval(() => {
      void sweepExpiredFiles().catch(error => logger.warn({ error }, 'Expired file sweep failed'))
      void sweepExpiredStoreRows().catch(error => logger.warn({ error }, 'Expired data store row sweep failed'))
    }, FILE_SWEEP_INTERVAL_MS)
    logger.info({ queue: QUEUE_NAME, concurrency: DEFAULT_CONCURRENCY, aiBudgetReconciliationIntervalMs: AI_BUDGET_RECONCILIATION_INTERVAL_MS }, 'Execution worker started')
  })()

  globalState[STARTED] = startup
  try {
    await startup
  } catch (error) {
    // A transient Redis/database startup failure must not permanently cache a
    // rejected promise. Clear only our own attempt so a later caller can retry;
    // concurrent callers still share the same in-flight startup promise.
    if (globalState[STARTED] === startup) delete globalState[STARTED]
    throw error
  }
}

/**
 * Called on shutdown. Lets running executions finish for `patientMs`, then asks the rest to stop at
 * the next safe point so each one releases its lease through its own cleanup. A released lease is
 * picked up by another worker at once instead of after the 90 second stale window. Work that already
 * reached an outside app keeps its in-flight marker, so recovery still fails closed on it.
 * Returns the ids still held when time ran out (their leases expire normally).
 */
export async function drainActiveExecutions(patientMs: number, totalMs: number): Promise<string[]> {
  return drainActive(
    activeExecutionIds,
    requestExecutionAbort,
    patientMs,
    totalMs,
    (count) => logger.warn({ count }, 'Shutdown: asking running executions to stop and release their leases'),
  )
}

export async function stopExecutionWorker(): Promise<void> {
  if (waitResumeTimer) { clearInterval(waitResumeTimer); waitResumeTimer = null }
  if (aiBudgetReconciliationTimer) { clearInterval(aiBudgetReconciliationTimer); aiBudgetReconciliationTimer = null }
  if (fileSweepTimer) { clearInterval(fileSweepTimer); fileSweepTimer = null }
  if (eventTriggerTimer) { clearInterval(eventTriggerTimer); eventTriggerTimer = null }
  if (officeEventTimer) { clearInterval(officeEventTimer); officeEventTimer = null }
  if (pendingRecoveryTimer) {
    clearInterval(pendingRecoveryTimer)
    pendingRecoveryTimer = null
  }
  if (scheduleTimer) { clearInterval(scheduleTimer); scheduleTimer = null }
  // QueueManager owns worker lifecycle; shutdown is coordinated there.
}
