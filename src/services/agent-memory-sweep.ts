import logger from '@/lib/logger'
import { supabaseAdmin } from '@/lib/db'

/**
 * Retention sweep for agent memory. Expired memory is never retrieved (checked at
 * retrieval), and this erases its text in the database through one atomic
 * function, in small batches, safe to run from several workers at once.
 */

export const MEMORY_SWEEP_BATCH = 500
export const MEMORY_SWEEP_MAX_BATCHES = 10
export const MEMORY_SWEEP_INTERVAL_MS = 60 * 60 * 1000

let timer: ReturnType<typeof setInterval> | null = null
let running = false

/** Erase expired memory text. Never throws; returns how many rows were erased. Logs counts only, never content. */
export async function sweepExpiredAgentMemory(): Promise<{ erased: number; failed: boolean }> {
  if (running) return { erased: 0, failed: false }
  running = true
  let erased = 0
  try {
    for (let batch = 0; batch < MEMORY_SWEEP_MAX_BATCHES; batch += 1) {
      const { data, error } = await supabaseAdmin.rpc('purge_expired_agent_memories', { p_limit: MEMORY_SWEEP_BATCH })
      if (error) {
        logger.error({ error, erased }, 'Agent memory retention sweep failed')
        return { erased, failed: true }
      }
      const count = Number(data)
      if (!Number.isFinite(count) || count < 0) {
        logger.error({ erased }, 'Agent memory retention sweep returned an invalid count')
        return { erased, failed: true }
      }
      erased += count
      if (count < MEMORY_SWEEP_BATCH) break
    }
    if (erased > 0) logger.info({ erased }, 'Erased expired agent memory')
    return { erased, failed: false }
  } catch (error) {
    logger.error({ error, erased }, 'Agent memory retention sweep failed')
    return { erased, failed: true }
  } finally {
    running = false
  }
}

export function startAgentMemorySweep(): void {
  if (timer) return
  void sweepExpiredAgentMemory()
  timer = setInterval(() => { void sweepExpiredAgentMemory() }, MEMORY_SWEEP_INTERVAL_MS)
  if (typeof timer === 'object' && timer !== null && 'unref' in timer) (timer as { unref: () => void }).unref()
  logger.info({ intervalMs: MEMORY_SWEEP_INTERVAL_MS, batch: MEMORY_SWEEP_BATCH }, 'Agent memory retention sweep started')
}

export function stopAgentMemorySweep(): void {
  if (timer) {
    clearInterval(timer)
    timer = null
    logger.info('Agent memory retention sweep stopped')
  }
}
