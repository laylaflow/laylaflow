/**
 * Error-workflow dispatch sweep — when a workflow is configured with an
 * "error workflow" (a fallback workflow that reacts to this one failing),
 * each failed/timeout execution of it starts one run of that error workflow
 * with the failure context as trigger data.
 *
 * Follows the exact same pattern as the existing sweep services
 * (failure-alert-sweep, stuck-execution-cleanup, execution-retention-sweep):
 * a setInterval timer + a stop function + a pure-ish sweep function.
 *
 * Strictly additive: a new file. No existing code is modified.
 *
 * Safety rules:
 *  - Executions triggered by 'error_handler' are NEVER dispatched again:
 *    a failing error workflow cannot recurse into itself or another error
 *    workflow (chains are hard-capped at depth 1).
 *  - The error workflow must belong to the same organization as the failed
 *    workflow, must be valid, and must be active. Otherwise the dispatch is
 *    skipped (logged, never retried for that execution).
 *  - One dispatch per failed execution, enforced two ways: the trigger
 *    idempotency key (`errorwf:<executionId>`) makes the underlying
 *    startExecution return the run created first on a race, and the
 *    execution's context marker (`error_workflow_dispatched`) stops the
 *    sweep from looking at the same failure twice.
 *
 * If the workflow has no error workflow configured, nothing happens —
 * org-level Slack alerting remains the failure-alert-sweep's job.
 */

import { supabaseAdmin, TABLES } from '@/lib/db'
import { startExecution } from './execution-engine'
import { encodeSensitiveField, decodeSensitiveField } from './data-encryption'
import logger from '@/lib/logger'

/** Injectable dispatch for tests: production always calls the real engine. */
export interface ErrorWorkflowSweepDeps {
  startExecution?: typeof startExecution
}

const SWEEP_INTERVAL_MS = 5 * 60 * 1000 // every 5 minutes
const FAILURE_STATUSES = ['failed', 'timeout']
/** Never dispatch for error-handler runs: caps error-workflow chains at depth 1. */
const EXCLUDED_TRIGGERED_BY = ['error_handler']
/** Hard bounds for the failure context handed to the error workflow. */
const MAX_FAILED_NODES = 10
const MAX_ERROR_MESSAGE_CHARS = 600

let sweepTimer: ReturnType<typeof setInterval> | null = null

export function startErrorWorkflowSweep(): void {
  void sweepDispatchErrorWorkflows()
  sweepTimer = setInterval(() => {
    void sweepDispatchErrorWorkflows()
  }, SWEEP_INTERVAL_MS)
  if (sweepTimer.unref) sweepTimer.unref()
  logger.info({ intervalMs: SWEEP_INTERVAL_MS }, 'Error workflow sweep started')
}

export function stopErrorWorkflowSweep(): void {
  if (sweepTimer) {
    clearInterval(sweepTimer)
    sweepTimer = null
  }
}

/**
 * Parse a workflow's `settings` column into its failure-handling config.
 * Malformed or absent settings mean "no error workflow configured".
 */
export function parseFailureSettings(settings: unknown): { errorWorkflowId?: string; notifySlackDisabled?: boolean } {
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return {}
  const onFailure = (settings as Record<string, unknown>).onFailure
  if (!onFailure || typeof onFailure !== 'object' || Array.isArray(onFailure)) return {}
  const record = onFailure as Record<string, unknown>
  const errorWorkflowId = typeof record.errorWorkflowId === 'string' && record.errorWorkflowId.trim()
    ? record.errorWorkflowId.trim()
    : undefined
  const notifySlackDisabled = record.notifySlack === false
  return { errorWorkflowId, notifySlackDisabled }
}

/**
 * Find recently-failed executions whose workflow has an error workflow
 * configured, and start one error-workflow run for each. Exposed for testing.
 */
export async function sweepDispatchErrorWorkflows(deps?: ErrorWorkflowSweepDeps): Promise<number> {
  const dispatch = deps?.startExecution ?? startExecution
  const cutoff = new Date(Date.now() - SWEEP_INTERVAL_MS).toISOString()

  const { data: failedExecs, error } = await supabaseAdmin
    .from(TABLES.executions)
    .select('id, workflow_id, project_id, status, error, triggered_by, trigger_data, finished_at, context')
    .in('status', FAILURE_STATUSES)
    .not('triggered_by', 'in', `(${EXCLUDED_TRIGGERED_BY.join(',')})`)
    .gte('finished_at', cutoff)
    .order('finished_at', { ascending: false })
    .limit(50)

  if (error || !failedExecs || failedExecs.length === 0) {
    if (error) logger.error({ error }, 'Error workflow sweep: failed execution query failed')
    return 0
  }

  let dispatchCount = 0
  for (const exec of failedExecs) {
    try {
      // The persisted context/error/trigger data are sealed at rest; decode before use.
      const context = (decodeSensitiveField('executions', 'context', exec.context) ?? {}) as Record<string, unknown>
      if (context.error_workflow_dispatched === true) continue

      // The failed workflow's settings decide whether anything should happen.
      const { data: workflow, error: workflowError } = await supabaseAdmin
        .from(TABLES.workflows)
        .select('id, name, project_id, settings')
        .eq('id', exec.workflow_id)
        .maybeSingle()
      if (workflowError) {
        logger.error({ executionId: exec.id, error: workflowError }, 'Error workflow sweep: workflow lookup failed')
        continue
      }
      if (!workflow) continue
      const { errorWorkflowId } = parseFailureSettings(workflow.settings)
      if (!errorWorkflowId) continue

      // A workflow cannot be its own error workflow: the run would react to
      // its own failure by failing the same way, forever.
      if (errorWorkflowId === String(workflow.id)) {
        logger.warn({ executionId: exec.id, workflowId: workflow.id }, 'Error workflow sweep: workflow references itself; skipping')
        continue
      }

      // Resolve the error workflow and verify it is usable and in-org. The
      // failed workflow's project pins the org; the error workflow must live
      // under a project of the same org, never another tenant's.
      const { data: failedProject, error: failedProjectError } = await supabaseAdmin
        .from(TABLES.projects)
        .select('org_id')
        .eq('id', exec.project_id)
        .maybeSingle()
      if (failedProjectError || !failedProject?.org_id) {
        logger.error({ executionId: exec.id, projectId: exec.project_id }, 'Error workflow sweep: failed-run org lookup failed')
        continue
      }
      const { data: errorWorkflow, error: errorWorkflowError } = await supabaseAdmin
        .from(TABLES.workflows)
        .select('id, name, project_id, is_valid, is_active')
        .eq('id', errorWorkflowId)
        .maybeSingle()
      if (errorWorkflowError) {
        logger.error({ executionId: exec.id, error: errorWorkflowError }, 'Error workflow sweep: error workflow lookup failed')
        continue
      }
      if (!errorWorkflow) {
        logger.warn({ executionId: exec.id, errorWorkflowId }, 'Error workflow sweep: configured error workflow no longer exists; skipping')
        continue
      }
      const { data: errorProject, error: errorProjectError } = await supabaseAdmin
        .from(TABLES.projects)
        .select('org_id')
        .eq('id', errorWorkflow.project_id)
        .maybeSingle()
      if (errorProjectError || !errorProject?.org_id) {
        logger.error({ executionId: exec.id, errorWorkflowId }, 'Error workflow sweep: error workflow org lookup failed')
        continue
      }
      if (String(errorProject.org_id) !== String(failedProject.org_id)) {
        logger.warn({ executionId: exec.id, errorWorkflowId }, 'Error workflow sweep: configured error workflow belongs to another organization; skipping')
        continue
      }
      if (errorWorkflow.is_valid !== true || errorWorkflow.is_active !== true) {
        logger.warn({ executionId: exec.id, errorWorkflowId }, 'Error workflow sweep: error workflow is inactive or invalid; skipping')
        continue
      }

      // Bounded failure summary. The original trigger payload is included so
      // the error workflow can act on the same event (it is sanitized and
      // sealed by the engine like any trigger data), but the failed nodes'
      // error text is truncated: an error message is for humans, not for
      // blowing past the trigger-data budget.
      const decodedError = decodeSensitiveField('executions', 'error', exec.error)
      const errorMessage = String((decodedError as Record<string, unknown> | null | undefined)?.message ?? 'Unknown error')
      const { data: failedNodeRows } = await supabaseAdmin
        .from(TABLES.node_executions)
        .select('node_id, node_type, status, error')
        .eq('execution_id', exec.id)
        .order('created_at', { ascending: false })
        .limit(MAX_FAILED_NODES)
      const failedNodes = (failedNodeRows || [])
        .filter((row: Record<string, unknown>) => row.status === 'failed' || row.status === 'timeout')
        .slice(0, MAX_FAILED_NODES)
        .map((row: Record<string, unknown>) => {
          const nodeError = decodeSensitiveField('node_executions', 'error', row.error)
          const nodeErrorMessage = String((nodeError as Record<string, unknown> | null | undefined)?.message ?? 'Unknown error')
          return {
            nodeId: String(row.node_id ?? ''),
            nodeType: String(row.node_type ?? ''),
            status: String(row.status ?? ''),
            error: nodeErrorMessage.slice(0, MAX_ERROR_MESSAGE_CHARS),
          }
        })

      const originalTriggerData = (decodeSensitiveField('executions', 'trigger_data', exec.trigger_data) ?? {}) as Record<string, unknown>
      const failureTriggerData: Record<string, unknown> = {
        failedExecutionId: String(exec.id),
        failedWorkflowId: String(workflow.id),
        failedWorkflowName: String(workflow.name ?? ''),
        failedWorkflowProjectId: String(exec.project_id ?? ''),
        status: String(exec.status ?? 'failed'),
        errorMessage: errorMessage.slice(0, MAX_ERROR_MESSAGE_CHARS),
        failedNodes,
        originalTriggerType: String(exec.triggered_by ?? ''),
        occurredAt: String(exec.finished_at ?? new Date().toISOString()),
        originalTriggerData,
      }

      const executionId = await dispatch({
        workflowId: String(errorWorkflow.id),
        projectId: String(errorWorkflow.project_id),
        triggeredBy: 'error_handler',
        triggerData: failureTriggerData,
        background: true,
        requireActive: true,
        triggerIdempotencyKey: `errorwf:${String(exec.id)}`,
      })

      // Mark AFTER a successful enqueue so a crash between enqueue and mark
      // re-sweeps into the idempotent path instead of losing the dispatch.
      await supabaseAdmin
        .from(TABLES.executions)
        .update({
          context: encodeSensitiveField('executions', 'context', { ...context, error_workflow_dispatched: true, error_workflow_execution_id: executionId }),
        })
        .eq('id', exec.id)

      dispatchCount += 1
      logger.info({ executionId, failedExecutionId: exec.id, errorWorkflowId }, 'Error workflow dispatched')
    } catch (dispatchError) {
      // One bad execution must not stop the sweep; without the context
      // marker the next pass retries via the idempotency key.
      logger.error({ executionId: exec.id, err: dispatchError }, 'Error workflow sweep: dispatch failed')
    }
  }

  if (dispatchCount > 0) {
    logger.info({ dispatchCount }, 'Error workflow sweep: dispatched runs')
  }
  return dispatchCount
}
