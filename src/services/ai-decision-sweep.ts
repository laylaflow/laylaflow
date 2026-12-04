/**
 * AI decision sweep — walks the workflows that completed runs recently and
 * files deterministic-replacement offers for AI steps whose decision keeps
 * coming out the same (see ai-decision-detector for the thresholds and the
 * fencing RPC). Follows the house sweep pattern: a setInterval timer, a stop
 * function, bounded work per pass, and injectable detection for tests.
 *
 * The pass only looks at runs completed since the previous pass (with a
 * catch-up window after a restart), so cost scales with actual automation
 * activity instead of polling the whole history table.
 */

import { supabaseAdmin, TABLES } from '@/lib/db'
import { detectForWorkflow } from './ai-decision-detector'
import logger from '@/lib/logger'

const SWEEP_INTERVAL_MS = 15 * 60 * 1000 // every 15 minutes
/** A restarted sweep re-reads at most this much catch-up history. */
const CATCHUP_MS = 2 * SWEEP_INTERVAL_MS
/** Hard bound on workflows examined per pass so a busy org cannot stall the worker. */
const MAX_WORKFLOWS_PER_SWEEP = 40
/** Upper bound on recent completed runs scanned per pass. */
const MAX_RECENT_EXECUTIONS = 600

let sweepTimer: ReturnType<typeof setInterval> | null = null
let lastSweepStartedAt: number | null = null

export async function sweepDetectRepeatingDecisions(
  deps: { detect?: typeof detectForWorkflow; now?: () => number } = {},
): Promise<{ workflowsScanned: number; proposalsCreated: number; skipped: number }> {
  const detect = deps.detect ?? detectForWorkflow
  const now = deps.now ?? (() => Date.now())

  const since = lastSweepStartedAt ?? now() - CATCHUP_MS
  lastSweepStartedAt = now()
  const sinceIso = new Date(since).toISOString()

  const { data: recent, error } = await supabaseAdmin
    .from(TABLES.executions)
    .select('workflow_id, created_at')
    .eq('status', 'completed')
    .gte('created_at', sinceIso)
    .order('created_at', { ascending: false })
    .limit(MAX_RECENT_EXECUTIONS)
  if (error) {
    logger.warn({ error }, 'AI decision sweep could not read recent executions')
    return { workflowsScanned: 0, proposalsCreated: 0, skipped: 0 }
  }

  const workflowIds: string[] = []
  for (const row of (recent || []) as Array<Record<string, unknown>>) {
    const id = String(row.workflow_id || '')
    if (id && !workflowIds.includes(id)) workflowIds.push(id)
    if (workflowIds.length >= MAX_WORKFLOWS_PER_SWEEP) break
  }

  let proposalsCreated = 0
  let skipped = 0
  for (const workflowId of workflowIds) {
    try {
      const result = await detect(workflowId)
      proposalsCreated += result.created
      skipped += result.skipped
    } catch (error) {
      logger.warn({ workflowId, error }, 'AI decision sweep failed for a workflow')
      skipped += 1
    }
  }

  if (workflowIds.length > 0) {
    logger.info({ workflowsScanned: workflowIds.length, proposalsCreated, skipped }, 'AI decision sweep pass complete')
  }
  return { workflowsScanned: workflowIds.length, proposalsCreated, skipped }
}

export function startAiDecisionSweep(): void {
  void sweepDetectRepeatingDecisions()
  sweepTimer = setInterval(() => {
    void sweepDetectRepeatingDecisions()
  }, SWEEP_INTERVAL_MS)
  if (sweepTimer.unref) sweepTimer.unref()
  logger.info({ intervalMs: SWEEP_INTERVAL_MS }, 'AI decision sweep started')
}

export function stopAiDecisionSweep(): void {
  if (sweepTimer) {
    clearInterval(sweepTimer)
    sweepTimer = null
  }
  lastSweepStartedAt = null
}
