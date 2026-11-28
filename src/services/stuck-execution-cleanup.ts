import logger from '@/lib/logger'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { cancelExecution } from './execution-engine'

/**
 * Stuck execution cleanup service.
 * Periodically scans for executions stuck in 'running' state
 * for longer than a configurable timeout (default: 30 minutes)
 * and marks them as 'timeout'.
 *
 * This handles the case where a worker crashes mid-execution
 * without the graceful shutdown handler firing.
 */

const DEFAULT_TIMEOUT_MS = 30 * 60 * 1000 // 30 minutes
const CHECK_INTERVAL_MS = 5 * 60 * 1000 // Check every 5 minutes

let cleanupTimer: ReturnType<typeof setInterval> | null = null

/**
 * Find and mark stuck executions as timed out.
 */
async function reconcileWebhookDeliveries(): Promise<void> {
  try {
    const { error } = await supabaseAdmin.rpc('reconcile_webhook_deliveries', { p_limit: 100 })
    if (error) logger.error({ error }, 'Failed to reconcile webhook delivery reservations')
  } catch (err) {
    logger.error({ err }, 'Webhook delivery reconciliation failed')
  }
}


async function reconcileTimedOutExecutionTrees(): Promise<void> {
  try {
    const { data, error } = await supabaseAdmin.rpc('reconcile_timed_out_execution_trees', { p_limit: 100 })
    if (error) throw error
    if (Number(data || 0) > 0) logger.info({ reconciledRoots: Number(data) }, 'Reconciled descendants of timed-out executions')
  } catch (error) {
    logger.error({ error }, 'Timed-out execution descendant reconciliation failed')
  }
}

async function reconcileCancelledExecutionTrees(): Promise<void> {
  try {
    const { data, error } = await supabaseAdmin.rpc('reconcile_cancelled_execution_trees', { p_limit: 100 })
    if (error) throw error
    if (Number(data || 0) > 0) logger.info({ reconciledRoots: Number(data) }, 'Reconciled late descendants of cancelled executions')
  } catch (error) {
    logger.error({ error }, 'Cancelled execution descendant reconciliation failed')
  }
}

async function expireHumanApprovals(): Promise<void> {
  try {
    const { error } = await supabaseAdmin.rpc('expire_human_approvals', { p_limit: 100 })
    if (error) logger.error({ error }, 'Failed to expire overdue human approvals')
  } catch (err) {
    logger.error({ err }, 'Human approval expiry reconciliation failed')
  }
}

async function cleanupStuckExecutions(): Promise<{ marked: number }> {
  const cutoff = new Date(Date.now() - DEFAULT_TIMEOUT_MS).toISOString()

  try {
    // Find executions that have been 'running' longer than the timeout
    const { data: stuckExecutions, error } = await supabaseAdmin
      .from(TABLES.executions)
      .select('id, worker_heartbeat_at')
      .eq('status', 'running')
      .lt('started_at', cutoff)

    if (error) {
      logger.error({ error }, 'Failed to query stuck executions')
      return { marked: 0 }
    }

    if (!stuckExecutions || stuckExecutions.length === 0) {
      return { marked: 0 }
    }

    const now = Date.now()
    const ids = stuckExecutions
      .filter((e) => {
        const heartbeat = (e as { worker_heartbeat_at?: string | null }).worker_heartbeat_at
        // Legacy executions have no heartbeat; for those, started_at is the
        // fallback selected by the query. Current workers are only reclaimed
        // when their heartbeat is actually stale.
        return !heartbeat || Number.isNaN(Date.parse(heartbeat)) || now - Date.parse(heartbeat) > DEFAULT_TIMEOUT_MS
      })
      .map(e => (e as { id: string }).id)

    if (ids.length === 0) return { marked: 0 }

    // The database predicate is authoritative. A worker may refresh its
    // heartbeat after the initial scan; aborting before this conditional
    // transition would kill a healthy worker even though the UPDATE correctly
    // refused to time it out.
    const { data: timedOutExecutions, error: updateError } = await supabaseAdmin
      .from(TABLES.executions)
      .update({
        status: 'timeout',
        finished_at: new Date().toISOString(),
        // Timeout is terminal: clear the stale lease atomically with the
        // status transition so no later diagnostic sees a live-looking owner.
        worker_lease_id: null,
        worker_heartbeat_at: null,
      })
      .in('id', ids)
      .eq('status', 'running')
      .lt('started_at', cutoff)
      .or(`worker_heartbeat_at.is.null,worker_heartbeat_at.lt.${cutoff}`)
      .select('id')

    if (updateError) {
      logger.error({ error: updateError, ids }, 'Failed to mark stuck executions as timeout')
      return { marked: 0 }
    }

    // Abort only records that actually crossed the terminal-state boundary.
    // Rows whose heartbeat renewed during the scan/update race remain running.
    const timedOutIds = (timedOutExecutions || []).map(execution => String(execution.id))
    for (const id of timedOutIds) {
      try {
        await cancelExecution(id)
      } catch (cancelError) {
        logger.error({ executionId: id, error: cancelError }, 'Timed-out execution descendants remain pending cancellation; reconciliation will retry')
      }
    }

    logger.warn(
      { count: timedOutIds.length, cutoff },
      'Marked stuck executions as timeout',
    )

    return { marked: timedOutIds.length }
  } catch (err) {
    logger.error({ err }, 'Stuck execution cleanup failed')
    return { marked: 0 }
  }
}

/**
 * Start the periodic cleanup job.
 */
export function startStuckExecutionCleanup(): void {
  if (cleanupTimer) return

  // Run once immediately on startup
  cleanupStuckExecutions()
  reconcileWebhookDeliveries()
  expireHumanApprovals()
  reconcileTimedOutExecutionTrees()
  reconcileCancelledExecutionTrees()

  cleanupTimer = setInterval(() => {
    cleanupStuckExecutions()
    reconcileWebhookDeliveries()
    expireHumanApprovals()
    reconcileTimedOutExecutionTrees()
    reconcileCancelledExecutionTrees()
  }, CHECK_INTERVAL_MS)

  // Allow Node.js to exit even if timer is running
  if (typeof cleanupTimer === 'object' && cleanupTimer !== null && 'unref' in cleanupTimer) {
    ;(cleanupTimer as { unref: () => void }).unref()
  }

  logger.info(
    { timeoutMs: DEFAULT_TIMEOUT_MS, intervalMs: CHECK_INTERVAL_MS },
    'Stuck execution cleanup started',
  )
}

/**
 * Stop the cleanup job (call on graceful shutdown).
 */
export function stopStuckExecutionCleanup(): void {
  if (cleanupTimer) {
    clearInterval(cleanupTimer)
    cleanupTimer = null
    logger.info('Stuck execution cleanup stopped')
  }
}

export { cleanupStuckExecutions }
