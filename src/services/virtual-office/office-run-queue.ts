// ===== Virtual Office — durable run queue =====
//
// A run is saved as 'queued' (with the work to do in its `job` column) and a
// worker picks it up. The database row is the source of truth; the queue job
// only nudges a worker. If publishing fails, the recovery sweep republishes the
// row, so a Redis blip never loses a run.

import logger from '@/lib/logger'
import { isRedisQueue, requeue } from '@/services/queue-manager'

export const OFFICE_RUN_QUEUE = 'office-runs'

/**
 * Where a run executes. 'queued' = a worker process (production, Redis present);
 * 'inline' = inside the request that started it (local development without Redis).
 * OFFICE_RUN_DISPATCH=inline|queued forces a mode.
 */
export function officeRunDispatch(): 'inline' | 'queued' {
  const forced = process.env.OFFICE_RUN_DISPATCH
  if (forced === 'inline' || forced === 'queued') return forced
  return isRedisQueue() ? 'queued' : 'inline'
}

/**
 * Nudge a worker. Never throws: a run that could not be published stays queued and the
 * recovery sweep republishes it.
 */
export async function publishOfficeRun(orgId: string, runId: string): Promise<boolean> {
  try {
    await requeue(OFFICE_RUN_QUEUE, runId, { orgId, runId })
    return true
  } catch (error) {
    logger.error({ orgId, runId, error }, 'Could not publish office run to the queue; the recovery sweep will retry')
    return false
  }
}
