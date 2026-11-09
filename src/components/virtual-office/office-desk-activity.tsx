'use client'

/**
 * Office desk activity line — per-desk recent activity.
 *
 * Renders the most recent activity events for a single desk's assigned
 * workflow directly under the desk card body, as a small timestamped
 * line. Each desk gets its own line — Alice's desk shows Alice's events,
 * Bob's desk shows Bob's. No global ticker.
 *
 * Differentiator vs n8n / Make / Zapier / Workato / Tray / ActivePieces /
 * Retool: none of those have a spatial team surface at all. Combined
 * with the desk workflow health overlay (Commit 9), this turns each
 * desk into a mini-dashboard: chip + sparkline = health, activity line
 * = what just happened.
 *
 * Strictly additive: a self-contained child component the existing
 * virtual-office-page.tsx renders inside each desk <article>. The page
 * file is modified by ONE additive JSX line and ONE additive import
 * line; no existing JSX, logic, or styling is changed.
 */

import { useMemo } from 'react'
import { formatDistanceToNow } from 'date-fns'
import { useAppStore } from '@/lib/store'
import { computeDeskActivity, type DeskActivityEvent } from '@/lib/office-desk-activity'

export interface OfficeDeskActivityProps {
  /** The workflow id assigned to this desk, or null. */
  assignedWorkflowId: string | null
  /** Maximum events to render per desk. Default 2. */
  maxEvents?: number
}

const TONE_CLASSES: Record<DeskActivityEvent['tone'], string> = {
  ok: 'text-emerald-300',
  fail: 'text-rose-300',
  info: 'text-slate-400',
}

const TONE_DOT_CLASSES: Record<DeskActivityEvent['tone'], string> = {
  ok: 'bg-emerald-400',
  fail: 'bg-rose-500',
  info: 'bg-slate-500',
}

export function OfficeDeskActivity({ assignedWorkflowId, maxEvents = 2 }: OfficeDeskActivityProps) {
  const workflows = useAppStore(s => s.workflows)
  const executions = useAppStore(s => s.executions)

  const events = useMemo(
    () => computeDeskActivity(assignedWorkflowId, workflows, executions, maxEvents),
    [assignedWorkflowId, workflows, executions, maxEvents],
  )

  if (events.length === 0) return null

  return (
    <div
      className="mt-2 flex flex-col gap-0.5 text-[10px]"
      data-testid="office-desk-activity"
    >
      {events.map(event => {
        const relative = safeFormatDistanceToNow(event.at)
        return (
          <div
            key={event.id}
            className="flex items-center gap-1.5"
            title={`${event.summary} · ${event.at}`}
          >
            <span
              aria-hidden
              className={`inline-block h-1.5 w-1.5 rounded-full ${TONE_DOT_CLASSES[event.tone]}`}
            />
            <span className={TONE_CLASSES[event.tone]}>{event.summary}</span>
            <span className="ml-auto text-slate-500">
              {relative}
            </span>
          </div>
        )
      })}
    </div>
  )
}

/** Wrap date-fns so a malformed timestamp never crashes the whole overlay. */
function safeFormatDistanceToNow(iso: string): string {
  try {
    const date = new Date(iso)
    if (Number.isNaN(date.getTime())) return ''
    return formatDistanceToNow(date, { addSuffix: true })
  } catch {
    return ''
  }
}
