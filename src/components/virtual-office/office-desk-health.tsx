'use client'

/**
 * Office desk workflow health overlay.
 *
 * Renders a tiny status chip + 7-run sparkline on a single office desk
 * card. The chip color and tooltip summarize the workflow's health
 * (active / running / failed / inactive / invalid / unassigned).
 *
 * Differentiator vs n8n / Make / Zapier / Workato / Tray / ActivePieces /
 * Retool: none of those have a spatial team surface at all. LaylaFlow's
 * Virtual Office is already unique; this overlay turns it from a roster
 * into a live team-pipeline dashboard — you glance at the floor and see
 * which workflows are healthy, which are failing, who is active.
 *
 * Strictly additive: a self-contained child component the existing
 * virtual-office-page.tsx renders inside each desk <article>. The page
 * file is modified by ONE additive JSX line (rendering this component)
 * and ONE additive import line; no existing JSX, logic, or styling is
 * changed.
 */

import { useMemo } from 'react'
import { useAppStore } from '@/lib/store'
import { computeDeskWorkflowHealth, HEALTH_COLORS } from '@/lib/office-desk-health'

export interface OfficeDeskHealthProps {
  /** The workflow id assigned to this desk, or null. */
  assignedWorkflowId: string | null
}

export function OfficeDeskHealth({ assignedWorkflowId }: OfficeDeskHealthProps) {
  const workflows = useAppStore(s => s.workflows)
  const executions = useAppStore(s => s.executions)

  // Recompute only when the inputs change. The store arrays are
  // reference-stable across renders unless they actually change, so this
  // memoization is cheap.
  const health = useMemo(
    () => computeDeskWorkflowHealth(assignedWorkflowId, workflows, executions),
    [assignedWorkflowId, workflows, executions],
  )

  const colors = HEALTH_COLORS[health.status]

  // Render nothing for unassigned desks — keep the card visually clean.
  if (health.status === 'unassigned') return null

  return (
    <div
      title={health.summary}
      className="mt-2 flex items-center gap-2 text-[10px]"
      data-testid="office-desk-health"
      data-status={health.status}
    >
      {/* Status dot */}
      <span
        aria-hidden
        className={`inline-block h-1.5 w-1.5 rounded-full ${colors.dot}`}
      />
      {/* Status text */}
      <span className={colors.chip}>
        {health.summary}
      </span>
      {/* 7-run sparkline */}
      {health.recentRuns.length > 0 && (
        <span className="ml-auto inline-flex items-end gap-px" aria-label={`Last ${health.recentRuns.length} runs`}>
          {health.recentRuns.map((run, i) => (
            <span
              key={i}
              aria-hidden
              title={run === 'ok' ? 'succeeded' : run === 'fail' ? 'failed' : 'other'}
              className={`inline-block w-1 rounded-sm ${
                run === 'ok'
                  ? 'bg-emerald-400'
                  : run === 'fail'
                    ? 'bg-rose-500'
                    : 'bg-slate-500'
              }`}
              style={{ height: run === 'ok' ? '10px' : run === 'fail' ? '6px' : '4px' }}
            />
          ))}
        </span>
      )}
    </div>
  )
}
