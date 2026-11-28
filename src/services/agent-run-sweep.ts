import logger from '@/lib/logger'
import { supabaseAdmin } from '@/lib/db'

/**
 * Recovery sweep for agent runs (Phase 3.3). A run whose process died never writes its "finished" state, so
 * it would stay "running" forever in the run history, the tool-action log and the delegation history. This
 * closes such rows as failed (RUN_INTERRUPTED) through one atomic SQL function, and removes task boards that
 * nobody has touched for a week. Budget reservations are NOT touched: an interrupted run keeps its
 * reservation like any other failed run. Counts are logged, never content.
 */

export const RUN_SWEEP_STALE_MINUTES = 60
export const BOARD_RETENTION_DAYS = 7
export const RUN_SWEEP_BATCH = 500
export const RUN_SWEEP_INTERVAL_MS = 15 * 60 * 1000

export interface RunSweepResult { runs: number; actions: number; delegations: number; boardTasks: number; failed: boolean }

let timer: ReturnType<typeof setInterval> | null = null
let running = false

const count = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.trunc(value) : -1)

/** Never throws. */
export async function sweepInterruptedAgentRuns(): Promise<RunSweepResult> {
  const empty: RunSweepResult = { runs: 0, actions: 0, delegations: 0, boardTasks: 0, failed: false }
  if (running) return empty
  running = true
  try {
    const { data, error } = await supabaseAdmin.rpc('sweep_agent_run_state', { p_stale_minutes: RUN_SWEEP_STALE_MINUTES, p_board_retention_days: BOARD_RETENTION_DAYS, p_limit: RUN_SWEEP_BATCH })
    if (error || !data || typeof data !== 'object') {
      logger.error({ error }, 'Agent run recovery sweep failed')
      return { ...empty, failed: true }
    }
    const raw = data as Record<string, unknown>
    const result = { runs: count(raw.runs), actions: count(raw.actions), delegations: count(raw.delegations), boardTasks: count(raw.boardTasks) }
    if (Object.values(result).some((n) => n < 0)) {
      logger.error('Agent run recovery sweep returned an invalid count')
      return { ...empty, failed: true }
    }
    if (result.runs + result.actions + result.delegations + result.boardTasks > 0) logger.warn(result, 'Agent run recovery sweep closed interrupted runs / removed idle boards')
    return { ...result, failed: false }
  } catch (error) {
    logger.error({ error }, 'Agent run recovery sweep failed')
    return { ...empty, failed: true }
  } finally {
    running = false
  }
}

export interface ProposalExpiryResult { pending: number; approved: number; failed: boolean }
let expiring = false

/**
 * Marks agent action proposals whose expiry time has passed as "expired" (pending ones nobody decided, and
 * approved ones nobody executed). Claiming already refuses expired proposals; this only keeps the stored
 * status truthful. Proposals whose execution has started are never touched. Never throws.
 */
export async function expireOverdueAgentActionProposals(): Promise<ProposalExpiryResult> {
  const empty: ProposalExpiryResult = { pending: 0, approved: 0, failed: false }
  if (expiring) return empty
  expiring = true
  try {
    const { data, error } = await supabaseAdmin.rpc('expire_agent_action_proposals', { p_limit: RUN_SWEEP_BATCH })
    const raw = (data ?? null) as Record<string, unknown> | null
    const pending = raw ? count(raw.pending) : -1
    const approved = raw ? count(raw.approved) : -1
    if (error || pending < 0 || approved < 0) {
      logger.error({ error }, 'Agent proposal expiry sweep failed')
      return { ...empty, failed: true }
    }
    if (pending + approved > 0) logger.info({ pending, approved }, 'Agent proposal expiry sweep marked proposals expired')
    return { pending, approved, failed: false }
  } catch (error) {
    logger.error({ error }, 'Agent proposal expiry sweep failed')
    return { ...empty, failed: true }
  } finally {
    expiring = false
  }
}

export function startAgentRunSweep(): void {
  if (timer) return
  const tick = () => { void sweepInterruptedAgentRuns(); void expireOverdueAgentActionProposals() }
  tick()
  timer = setInterval(tick, RUN_SWEEP_INTERVAL_MS)
  if (typeof timer === 'object' && timer !== null && 'unref' in timer) (timer as { unref: () => void }).unref()
  logger.info({ intervalMs: RUN_SWEEP_INTERVAL_MS, staleMinutes: RUN_SWEEP_STALE_MINUTES }, 'Agent run recovery sweep started')
}

export function stopAgentRunSweep(): void {
  if (timer) {
    clearInterval(timer)
    timer = null
    logger.info('Agent run recovery sweep stopped')
  }
}
