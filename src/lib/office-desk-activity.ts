/**
 * Office desk activity — per-desk recent activity line.
 *
 * Pure logic that derives a short list of recent activity events for one
 * desk's assigned workflow, from the existing `executions` + `workflows`
 * arrays in the app store. The presentation component
 * (office-desk-activity.tsx) renders this as a tiny timestamped line
 * directly under each desk card.
 *
 * Differentiator vs n8n / Make / Zapier / Workato / Tray / ActivePieces /
 * Retool: none of those have a spatial team surface at all. LaylaFlow's
 * Virtual Office is already unique; this commit makes it a per-desk
 * mini-dashboard — chip + sparkline (Commit 9) tells you the workflow's
 * *health*; this activity line tells you *what just happened* on it.
 *
 * Strictly additive: a new file. No existing code is modified. The desk
 * activity is computed entirely from data already loaded into the app
 * store; no new API endpoint, no schema migration.
 */

import type { Execution, WorkflowSummary } from '@/lib/types'

export type ActivityKind =
  | 'run_succeeded'
  | 'run_failed'
  | 'run_started'
  | 'workflow_activated'
  | 'workflow_deactivated'
  | 'workflow_saved'

export interface DeskActivityEvent {
  /** Stable id (used as React key). */
  id: string
  /** What happened. */
  kind: ActivityKind
  /** ISO timestamp of when it happened. */
  at: string
  /** Human-readable summary, e.g. "Run succeeded" or "Workflow activated". */
  summary: string
  /** Coarse type for coloring: ok / fail / info. */
  tone: 'ok' | 'fail' | 'info'
}

/**
 * Derive the most recent activity events for a desk's assigned workflow.
 *
 * @param assignedWorkflowId The workflow id assigned to this desk, or null.
 * @param workflows All workflows (used for the workflow name and a fallback
 *                  "workflow_saved" event if there are no executions yet).
 * @param executions All executions visible to the user; we filter by
 *                  workflowId === assignedWorkflowId.
 * @param maxEvents Maximum events to return. Default 2.
 */
export function computeDeskActivity(
  assignedWorkflowId: string | null,
  workflows: readonly WorkflowSummary[],
  executions: readonly Execution[],
  maxEvents = 2,
): DeskActivityEvent[] {
  if (!assignedWorkflowId) return []

  const workflow = workflows.find(w => w.id === assignedWorkflowId)
  const workflowExecs = executions
    .filter(e => e.workflowId === assignedWorkflowId)
    .sort((a, b) => (b.startedAt ?? '').localeCompare(a.startedAt ?? ''))

  // Build a per-execution event based on status. In-flight runs first
  // (they're more interesting than a stale saved event); then terminal
  // runs; then fall back to a synthetic "workflow_saved" event derived
  // from the workflow's updatedAt timestamp if there are no executions.
  const events: DeskActivityEvent[] = []

  // In-flight runs are most interesting — surface them first.
  const inFlight = workflowExecs
    .filter(e => e.status === 'running' || e.status === 'waiting' || e.status === 'pending')
    .slice(0, maxEvents)
  for (const e of inFlight) {
    events.push({
      id: `exec-${e.id}`,
      kind: 'run_started',
      at: e.startedAt ?? e.createdAt,
      summary: summaryForRunStarted(e),
      tone: 'info',
    })
  }

  // If we still need more, fill from terminal runs (newest first).
  if (events.length < maxEvents) {
    const needed = maxEvents - events.length
    const terminal = workflowExecs
      .filter(e => e.status === 'completed' || e.status === 'failed' || e.status === 'timeout' || e.status === 'cancelled')
      .slice(0, needed)
    for (const e of terminal) {
      events.push({
        id: `exec-${e.id}`,
        kind: kindForTerminal(e),
        at: e.finishedAt ?? e.startedAt ?? e.createdAt,
        summary: summaryForTerminal(e),
        tone: toneForTerminal(e),
      })
    }
  }

  // If we still have nothing, surface a "workflow_saved" event from the
  // workflow's updatedAt — this means a freshly created workflow with no
  // executions yet still shows something on the desk.
  if (events.length === 0 && workflow && workflow.updatedAt) {
    events.push({
      id: `wf-saved-${workflow.id}`,
      kind: 'workflow_saved',
      at: workflow.updatedAt,
      summary: 'Workflow saved',
      tone: 'info',
    })
  }

  // Sort by at desc, take the top maxEvents. (In-flight events already
  // have an earlier timestamp than terminal runs in most cases, so the
  // final sort is what shapes the order on the card.)
  return events
    .sort((a, b) => (b.at ?? '').localeCompare(a.at ?? ''))
    .slice(0, maxEvents)
}

function kindForTerminal(e: Execution): ActivityKind {
  if (e.status === 'completed') return 'run_succeeded'
  if (e.status === 'failed' || e.status === 'timeout') return 'run_failed'
  // cancelled — surface as run_failed with a softer tone handled below.
  return 'run_failed'
}

function toneForTerminal(e: Execution): DeskActivityEvent['tone'] {
  if (e.status === 'completed') return 'ok'
  if (e.status === 'cancelled') return 'info'
  return 'fail'
}

function summaryForTerminal(e: Execution): string {
  if (e.status === 'completed') return 'Run succeeded'
  if (e.status === 'failed') return 'Run failed'
  if (e.status === 'timeout') return 'Run timed out'
  if (e.status === 'cancelled') return 'Run cancelled'
  return `Run ${e.status}`
}

function summaryForRunStarted(e: Execution): string {
  if (e.status === 'running') return 'Run in progress'
  if (e.status === 'waiting') return 'Run waiting for approval'
  if (e.status === 'pending') return 'Run queued'
  return 'Run started'
}
