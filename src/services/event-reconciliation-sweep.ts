/**
 * Event reconciliation sweep — the at-least-once backstop for native
 * webhook subscriptions.
 *
 * The inline emitters hook the main execution terminal paths, but a
 * terminal-state write that bypasses them (a cancel route, a recovery
 * script, a future code path) must not silently lose events. This sweep:
 *
 *   1. scans executions that reached a terminal state inside the lookback
 *      window and re-emits their events — the unique (subscription_id,
 *      event_id) key makes re-emission a no-op for anything already
 *      delivered, so overlap is cheap;
 *   2. requeues deliveries stuck in 'delivering' because a worker crashed
 *      mid-flight (`recover_stuck_event_deliveries` RPC);
 *   3. re-enqueues due pending/failed deliveries whose queue job was lost
 *      (the enqueue is not transactional with the insert, and an in-memory
 *      dev queue or a Redis restart can drop jobs).
 *
 * Follows the existing sweep pattern (webhook-health-sweep, failure-alert-sweep).
 */

import logger from '@/lib/logger'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { emitExecutionTerminalEvent } from './event-emitter'
import { enqueueDelivery } from './event-subscription-service'

const SWEEP_INTERVAL_MS = 5 * 60 * 1000
const EXECUTION_LOOKBACK_MS = 15 * 60 * 1000
const MAX_EXECUTIONS_PER_SWEEP = 500
const STALE_DUE_MS = 5 * 60 * 1000
const MAX_REENQUEUE_PER_SWEEP = 100

let sweepTimer: ReturnType<typeof setInterval> | null = null

export function startEventReconciliationSweep(): void {
  void runEventReconciliationSweep()
  sweepTimer = setInterval(() => {
    void runEventReconciliationSweep()
  }, SWEEP_INTERVAL_MS)
  if (sweepTimer.unref) sweepTimer.unref()
  logger.info({ intervalMs: SWEEP_INTERVAL_MS }, 'Event reconciliation sweep started')
}

export function stopEventReconciliationSweep(): void {
  if (sweepTimer) {
    clearInterval(sweepTimer)
    sweepTimer = null
    logger.info('Event reconciliation sweep stopped')
  }
}

export async function runEventReconciliationSweep(): Promise<void> {
  try {
    await sweepTerminalExecutions()
  } catch (error) {
    logger.error({ error }, 'Event reconciliation sweep failed while scanning terminal executions')
  }
  try {
    await recoverStuckDeliveries()
  } catch (error) {
    logger.error({ error }, 'Event reconciliation sweep failed while recovering stuck deliveries')
  }
  try {
    await reenqueueStaleDueDeliveries()
  } catch (error) {
    logger.error({ error }, 'Event reconciliation sweep failed while re-enqueueing due deliveries')
  }
}

/**
 * Re-emit events for recently terminal executions. Exported for testing.
 * Returns the number of executions examined.
 */
export async function sweepTerminalExecutions(): Promise<number> {
  const cutoff = new Date(Date.now() - EXECUTION_LOOKBACK_MS).toISOString()
  const { data, error } = await supabaseAdmin
    .from(TABLES.executions)
    .select('id, status, finished_at')
    .in('status', ['completed', 'failed', 'timeout', 'cancelled'])
    .gte('finished_at', cutoff)
    .order('finished_at', { ascending: false })
    .limit(MAX_EXECUTIONS_PER_SWEEP)
  if (error) {
    logger.error({ error }, 'Could not scan terminal executions for event reconciliation')
    return 0
  }
  const rows = data ?? []
  for (const row of rows) {
    const executionId = String((row as Record<string, unknown>).id)
    // Emission dedupes on (subscription, exec:<id>:<status>); already
    // delivered events are insert-ignored without re-enqueueing.
    await emitExecutionTerminalEvent({ executionId })
  }
  if (rows.length > 0) {
    logger.info({ count: rows.length }, 'Event reconciliation sweep re-emitted terminal execution events')
  }
  return rows.length
}

async function recoverStuckDeliveries(): Promise<void> {
  const { data, error } = await supabaseAdmin.rpc('recover_stuck_event_deliveries', {
    p_older_than: '10 minutes',
  })
  if (error) {
    logger.error({ error }, 'Could not recover stuck event deliveries')
    return
  }
  const ids = (data as unknown as Array<{ id: string }> | null) ?? []
  for (const row of ids) {
    await enqueueDelivery(String(row.id))
  }
  if (ids.length > 0) {
    logger.warn({ count: ids.length }, 'Requeued event deliveries abandoned by a crashed worker')
  }
}

async function reenqueueStaleDueDeliveries(): Promise<void> {
  const staleBefore = new Date(Date.now() - STALE_DUE_MS).toISOString()
  const { data, error } = await supabaseAdmin
    .from(TABLES.event_deliveries)
    .select('id')
    .in('status', ['pending', 'failed'])
    .lte('next_attempt_at', new Date().toISOString())
    .lt('updated_at', staleBefore)
    .order('next_attempt_at', { ascending: true })
    .limit(MAX_REENQUEUE_PER_SWEEP)
  if (error) {
    logger.error({ error }, 'Could not scan stale due event deliveries')
    return
  }
  const rows = data ?? []
  for (const row of rows) {
    await enqueueDelivery(String((row as Record<string, unknown>).id))
  }
  if (rows.length > 0) {
    logger.warn({ count: rows.length }, 'Re-enqueued event deliveries whose queue job was lost')
  }
}
