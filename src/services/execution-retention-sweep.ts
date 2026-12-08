/**
 * Execution retention sweep — periodically deletes old executions
 * and their child node_executions to prevent the database from
 * growing unbounded at scale.
 *
 * Follows the same pattern as the existing sweep services
 * (stuck-execution-cleanup, agent-memory-sweep, agent-run-sweep):
 *  - A setInterval timer that fires every N hours
 *  - A stop function that clears the timer
 *  - An env-var-controlled retention period (default: 90 days)
 *  - A batch deletion (max 500 per sweep) to avoid long-running
 *    transactions that could block other queries
 *
 * Strictly additive: a new file. No existing code is modified.
 * The worker.ts entry point will import and start this service
 * alongside the existing sweeps — that's the one additive edit.
 */

import { supabaseAdmin, TABLES } from '@/lib/db'
import logger from '@/lib/logger'

const SWEEP_INTERVAL_MS = 6 * 60 * 60 * 1000 // every 6 hours
const DEFAULT_RETENTION_DAYS = 90
const BATCH_SIZE = 500

let sweepTimer: ReturnType<typeof setInterval> | null = null
// AUDIT fix: warn once per process when workflow_versions cleanup keeps
// failing, instead of skipping silently on every sweep.
let versionCleanupWarned = false

/**
 * Start the execution retention sweep. Runs immediately, then every
 * SWEEP_INTERVAL_MS. Each run deletes up to BATCH_SIZE executions
 * (and their child node_executions via FK cascade) that are older
 * than the retention period.
 */
export function startExecutionRetentionSweep(): void {
  const retentionDays = parseInt(
    process.env.EXECUTION_RETENTION_DAYS ?? String(DEFAULT_RETENTION_DAYS),
    10,
  )
  if (!Number.isFinite(retentionDays) || retentionDays < 1) {
    logger.warn({ retentionDays }, 'Execution retention sweep: invalid retention period, skipping')
    return
  }

  // Run immediately on start.
  void sweepOldExecutions(retentionDays)

  // Then on interval.
  sweepTimer = setInterval(() => {
    void sweepOldExecutions(retentionDays)
  }, SWEEP_INTERVAL_MS)

  // Don't keep the process alive just for this timer.
  if (sweepTimer.unref) sweepTimer.unref()

  logger.info({ retentionDays, intervalMs: SWEEP_INTERVAL_MS }, 'Execution retention sweep started')
}

/** Stop the sweep. Called during worker shutdown. */
export function stopExecutionRetentionSweep(): void {
  if (sweepTimer) {
    clearInterval(sweepTimer)
    sweepTimer = null
    logger.info('Execution retention sweep stopped')
  }
}

/**
 * Delete executions older than the retention period. Returns the
 * count of deleted executions. Called by the sweep timer and
 * directly by tests.
 *
 * node_executions have `on delete cascade` from executions, so
 * deleting an execution row automatically deletes its child
 * node_executions — no separate delete needed.
 */
export async function sweepOldExecutions(retentionDays: number): Promise<number> {
  const cutoff = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000).toISOString()

  try {
    // Delete in batches to avoid long-running transactions. Each
    // batch deletes up to BATCH_SIZE rows that are older than the
    // cutoff. We use the `id` column to find the oldest rows.
    const { data: oldExecs, error: findError } = await supabaseAdmin
      .from(TABLES.executions)
      .select('id')
      .lt('created_at', cutoff)
      .order('created_at', { ascending: true })
      .limit(BATCH_SIZE)

    if (findError) {
      logger.error({ error: findError }, 'Execution retention sweep: could not find old executions')
      return 0
    }

    if (!oldExecs || oldExecs.length === 0) {
      return 0
    }

    const idsToDelete = oldExecs.map(e => e.id as string)

    const { error: deleteError } = await supabaseAdmin
      .from(TABLES.executions)
      .delete()
      .in('id', idsToDelete)

    if (deleteError) {
      logger.error({ error: deleteError, count: idsToDelete.length }, 'Execution retention sweep: delete failed')
      return 0
    }

    logger.info({ deleted: idsToDelete.length, cutoff, retentionDays }, 'Execution retention sweep: deleted old executions')

    // Also clean up workflow_versions older than the retention period
    // (each save creates a version snapshot; these grow unbounded too).
    try {
      const { error: versionDeleteError } = await supabaseAdmin
        .from(TABLES.workflow_versions)
        .delete()
        .lt('created_at', cutoff)
      if (versionDeleteError) {
        logger.warn({ error: versionDeleteError }, 'Execution retention sweep: could not delete old workflow versions')
      }
    } catch (versionCleanupError) {
      // AUDIT fix: skipping silently meant a missing migration permanently
      // disabled version cleanup with no signal — unbounded table growth.
      // Warn once per process so operators see it without log spam.
      if (!versionCleanupWarned) {
        versionCleanupWarned = true
        logger.warn({ error: versionCleanupError }, 'Execution retention sweep: workflow_versions cleanup is failing and has been skipped — old versions will accumulate until this is fixed')
      } else {
        logger.debug({ error: versionCleanupError }, 'Execution retention sweep: workflow_versions cleanup still failing')
      }
    }

    return idsToDelete.length
  } catch (error) {
    logger.error({ error }, 'Execution retention sweep: unexpected error')
    return 0
  }
}
