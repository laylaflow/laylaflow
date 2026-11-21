/**
 * Office desk workflow health — pure logic.
 *
 * Pure helpers that compute a per-desk health summary from the existing
 * `workflows` and `executions` arrays in the app store. The desk health
 * overlay component (office-desk-health.tsx) renders this summary as a
 * status chip + a 7-run sparkline on each desk card.
 *
 * Differentiator vs n8n / Make / Zapier / Workato / Tray / ActivePieces /
 * Retool: none of those have a spatial team surface at all. LaylaFlow's
 * Virtual Office is already unique; this module turns it from a roster
 * into a live team-pipeline dashboard — you glance at the floor and see
 * which workflows are healthy, which are failing, who is active.
 *
 * Strictly additive: a new file. No existing code is modified.
 */

import type { Execution, WorkflowSummary } from '@/lib/types'

export type WorkflowHealthStatus = 'active' | 'running' | 'failed' | 'inactive' | 'invalid' | 'unassigned'

export interface DeskWorkflowHealth {
  /** Workflow id assigned to this desk, or null. */
  workflowId: string | null
  /** Coarse health status for the chip. */
  status: WorkflowHealthStatus
  /** Human-readable summary, e.g. "Running · 2 in flight". */
  summary: string
  /** Last 7 runs (oldest → newest), each condensed to 'ok' | 'fail' | 'other'.
   * Empty when there are no executions. */
  recentRuns: Array<'ok' | 'fail' | 'other'>
  /** Count of executions currently in flight (running or waiting). */
  inFlight: number
  /** Count of failed or timed-out executions among the recent 7. */
  failed: number
  /** Total duration of recent successful executions in ms (used for the
   * tooltip, not the chip itself). */
  totalSuccessfulDurationMs: number
}

/**
 * Compute the health summary for one desk's assigned workflow.
 *
 * @param assignedWorkflowId The desk's `assignedWorkflowId`, or null.
 * @param workflows All workflows in the org (used to resolve isActive / isValid).
 * @param executions All executions visible to the user (we filter by workflowId).
 * @param recentRunCount How many runs to consider for the sparkline. Default 7.
 */
export function computeDeskWorkflowHealth(
  assignedWorkflowId: string | null,
  workflows: readonly WorkflowSummary[],
  executions: readonly Execution[],
  recentRunCount = 7,
): DeskWorkflowHealth {
  if (!assignedWorkflowId) {
    return {
      workflowId: null,
      status: 'unassigned',
      summary: 'No workflow assigned',
      recentRuns: [],
      inFlight: 0,
      failed: 0,
      totalSuccessfulDurationMs: 0,
    }
  }

  const workflow = workflows.find(w => w.id === assignedWorkflowId)

  // Filter executions for this workflow, newest first.
  const workflowExecs = executions
    .filter(e => e.workflowId === assignedWorkflowId)
    .sort((a, b) => (b.startedAt ?? '').localeCompare(a.startedAt ?? ''))

  // Compute the in-flight count.
  const inFlight = workflowExecs.filter(e =>
    e.status === 'running' || e.status === 'waiting' || e.status === 'pending'
  ).length

  // Take the last N terminal runs (skip in-flight) for the sparkline.
  const terminal = workflowExecs
    .filter(e => e.status === 'completed' || e.status === 'failed' || e.status === 'timeout' || e.status === 'cancelled')
    .slice(0, recentRunCount)
    .reverse() // oldest → newest for the sparkline
  const recentRuns: Array<'ok' | 'fail' | 'other'> = terminal.map(e =>
    e.status === 'completed' ? 'ok' : (e.status === 'failed' || e.status === 'timeout') ? 'fail' : 'other'
  )
  const failed = recentRuns.filter(r => r === 'fail').length
  const totalSuccessfulDurationMs = terminal
    .filter(e => e.status === 'completed' && e.durationMs !== null)
    .reduce((sum, e) => sum + (e.durationMs ?? 0), 0)

  // Coarse status for the chip.
  let status: WorkflowHealthStatus
  if (workflow && !workflow.isValid) {
    status = 'invalid'
  } else if (inFlight > 0) {
    status = 'running'
  } else if (workflow && !workflow.isActive) {
    status = 'inactive'
  } else if (failed > 0) {
    status = 'failed'
  } else if (workflowExecs.length === 0) {
    // No runs ever; treat as inactive unless the workflow is active.
    status = workflow && workflow.isActive ? 'active' : 'inactive'
  } else {
    status = 'active'
  }

  // Summary string for the tooltip. The 'unassigned' status is handled
  // earlier with its own return, so the switch never reaches it; the
  // unreachable case is documented for exhaustiveness rather than removed.
  let summary: string
  switch (status) {
    case 'invalid': summary = 'Workflow has configuration errors'; break
    case 'running': summary = `Running · ${inFlight} in flight`; break
    case 'failed': summary = `${failed} of last ${recentRuns.length} run(s) failed`; break
    case 'inactive': summary = 'Workflow is inactive'; break
    case 'active': summary = `Healthy · ${recentRuns.length} recent run${recentRuns.length === 1 ? '' : 's'}`; break
    default: summary = 'No workflow assigned'; break
  }

  return {
    workflowId: assignedWorkflowId,
    status,
    summary,
    recentRuns,
    inFlight,
    failed,
    totalSuccessfulDurationMs,
  }
}

/** Color (Tailwind classes) for each health status, for the chip + sparkline. */
export const HEALTH_COLORS: Record<WorkflowHealthStatus, { dot: string; chip: string; spark: string }> = {
  active: { dot: 'bg-emerald-400', chip: 'text-emerald-300', spark: 'bg-emerald-400' },
  running: { dot: 'bg-amber-400', chip: 'text-amber-300', spark: 'bg-amber-400' },
  failed: { dot: 'bg-rose-500', chip: 'text-rose-300', spark: 'bg-rose-500' },
  inactive: { dot: 'bg-slate-500', chip: 'text-slate-400', spark: 'bg-slate-500' },
  invalid: { dot: 'bg-orange-500', chip: 'text-orange-300', spark: 'bg-orange-500' },
  unassigned: { dot: 'bg-slate-700', chip: 'text-slate-500', spark: 'bg-slate-700' },
}
