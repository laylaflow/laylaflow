// ===== Virtual Office: retention sweep =====
//
// Finished runs (completed, rejected or failed) older than EXECUTION_RETENTION_DAYS are deleted together with
// their steps and desk events (foreign keys cascade). Runs that are queued, running or waiting for approval are
// never touched, however old. Follows the canvas execution retention sweep: same setting, same 90 day default.

import { supabaseAdmin, TABLES } from '@/lib/db'
import logger from '@/lib/logger'
import { sweepOldDeskMessages } from './office-desk-inbox'

const SWEEP_INTERVAL_MS = 6 * 60 * 60 * 1000
const DEFAULT_RETENTION_DAYS = 90
const BATCH_SIZE = 500
const FINISHED = ['completed', 'rejected', 'failed']

let timer: ReturnType<typeof setInterval> | null = null

export function officeRetentionDays(value: string | undefined = process.env.EXECUTION_RETENTION_DAYS): number | null {
  const days = Number.parseInt(value ?? String(DEFAULT_RETENTION_DAYS), 10)
  return Number.isFinite(days) && days >= 1 ? days : null
}

/** Delete one batch of old finished runs. Returns how many were deleted. */
export async function sweepOldOfficeRuns(retentionDays: number, now = Date.now()): Promise<number> {
  const cutoff = new Date(now - retentionDays * 24 * 60 * 60 * 1000).toISOString()
  try {
    const { data, error } = await supabaseAdmin
      .from(TABLES.virtual_office_runs)
      .select('id')
      .in('status', FINISHED)
      .lt('updated_at', cutoff)
      .order('updated_at', { ascending: true })
      .limit(BATCH_SIZE)
    if (error) { logger.error({ error }, 'Office retention sweep: could not find old runs'); return 0 }
    const ids = (data ?? []).map(row => String((row as { id: string }).id))
    if (ids.length === 0) return 0
    const { error: deleteError } = await supabaseAdmin
      .from(TABLES.virtual_office_runs)
      .delete()
      .in('id', ids)
      .in('status', FINISHED)
    if (deleteError) { logger.error({ error: deleteError, count: ids.length }, 'Office retention sweep: delete failed'); return 0 }
    logger.info({ deleted: ids.length, cutoff, retentionDays }, 'Office retention sweep: deleted old runs')
    return ids.length
  } catch (error) {
    logger.error({ error: error instanceof Error ? error.message : String(error) }, 'Office retention sweep failed')
    return 0
  }
}

export function startOfficeRetentionSweep(): void {
  const days = officeRetentionDays()
  if (days === null) { logger.warn('Office retention sweep: invalid retention period, skipping'); return }
  const sweepAll = async () => { await sweepOldOfficeRuns(days); await sweepOldDeskMessages(days) }
  void sweepAll()
  timer = setInterval(() => { void sweepAll() }, SWEEP_INTERVAL_MS)
  if (timer.unref) timer.unref()
  logger.info({ retentionDays: days, intervalMs: SWEEP_INTERVAL_MS }, 'Office retention sweep started')
}

export function stopOfficeRetentionSweep(): void {
  if (timer) { clearInterval(timer); timer = null }
}
