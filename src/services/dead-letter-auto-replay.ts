/**
 * Automatic, bounded replay of dead-lettered executions (self-healing queue).
 *
 * An execution is dead-lettered with reason `queue_republish_limit` when it
 * stayed pending through the republish limit without a worker claiming it
 * (see execution-queue-fairness.ts). Such a row never started, so no step ran
 * and no provider side effect happened; replaying it is safe. The decision is
 * made inside the `auto_replay_dead_letters` RPC (migration 0232) under row
 * locks so concurrent workers can never replay the same row twice, and so the
 * safety rules live next to the data:
 *
 * - only `queue_republish_limit` rows that never started and have no node
 *   executions (anything that ran a step is left for the explicit replay
 *   endpoints);
 * - at most N automatic replays per execution, then it stays dead-lettered
 *   for a person;
 * - exponential backoff between replays (base * 2^replays, capped at 1 hour).
 *
 * The RPC only flips the row back to `pending`; the worker's existing
 * pending-recovery loop republishes it to the queue, so no second queue or
 * delivery path exists.
 */

import { supabaseAdmin } from '@/lib/db'
import logger from '@/lib/logger'

export const DEFAULT_AUTO_REPLAY_MAX = 3
export const DEFAULT_AUTO_REPLAY_BASE_BACKOFF_SECONDS = 300
export const DEFAULT_AUTO_REPLAY_BATCH = 25

function readPositiveInt(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name]
  if (raw === undefined || raw.trim() === '') return fallback
  const parsed = Number(raw)
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    logger.warn({ name, value: raw }, 'Ignoring invalid dead-letter auto-replay setting; using the default')
    return fallback
  }
  return parsed
}

/** DEAD_LETTER_AUTO_REPLAY_ENABLED=false turns the sweep off. On by default. */
export function isDeadLetterAutoReplayEnabled(): boolean {
  const raw = process.env.DEAD_LETTER_AUTO_REPLAY_ENABLED
  if (raw === undefined) return true
  return !['false', '0', 'off', 'no'].includes(raw.trim().toLowerCase())
}

/** Maximum automatic replays per execution. 0 disables replay while keeping the sweep wired. */
export function autoReplayMax(): number {
  return readPositiveInt('DEAD_LETTER_AUTO_REPLAY_MAX', DEFAULT_AUTO_REPLAY_MAX, 0, 20)
}

export function autoReplayBaseBackoffSeconds(): number {
  return readPositiveInt('DEAD_LETTER_AUTO_REPLAY_BACKOFF_SECONDS', DEFAULT_AUTO_REPLAY_BASE_BACKOFF_SECONDS, 10, 3600)
}

export interface AutoReplayResult {
  replayed: number
  executionIds: string[]
}

let inFlight = false

/**
 * Run one sweep. Never throws: a failed sweep is logged and reports zero so
 * the worker loop keeps running. Overlapping calls in one process are skipped.
 */
export async function autoReplayDeadLetters(): Promise<AutoReplayResult> {
  const empty: AutoReplayResult = { replayed: 0, executionIds: [] }
  if (!isDeadLetterAutoReplayEnabled()) return empty
  if (inFlight) return empty
  inFlight = true
  try {
    const { data, error } = await supabaseAdmin.rpc('auto_replay_dead_letters', {
      p_max_replays: autoReplayMax(),
      p_base_backoff_seconds: autoReplayBaseBackoffSeconds(),
      p_limit: DEFAULT_AUTO_REPLAY_BATCH,
    })
    if (error) {
      logger.error({ error }, 'Dead-letter auto-replay sweep failed')
      return empty
    }
    const rows = Array.isArray(data) ? (data as Array<{ id?: unknown; replay_number?: unknown }>) : []
    const executionIds = rows
      .map((row) => (typeof row?.id === 'string' ? row.id : ''))
      .filter((id) => id.length > 0)
    if (executionIds.length > 0) {
      logger.warn({ count: executionIds.length, executionIds }, 'Automatically replayed dead-lettered executions that never started')
    }
    return { replayed: executionIds.length, executionIds }
  } catch (error) {
    logger.error({ error }, 'Dead-letter auto-replay sweep threw')
    return empty
  } finally {
    inFlight = false
  }
}

export function __resetAutoReplayForTests(): void {
  inFlight = false
}
