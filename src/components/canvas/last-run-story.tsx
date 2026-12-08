'use client'

/**
 * Last-run story line — bottom-left of the canvas, next to the zoom controls.
 *
 * One quiet line that tells the story of the most recent run:
 *   `3 ok · 1 waiting · 42s`
 * Counts come from the run's per-node records (the same map the status
 * badges and spines read); duration comes from the execution record. Actual
 * per-run cost is not recorded per execution yet, so the line shows only
 * what the store can prove — nothing is invented.
 *
 * Clicking the line selects that run in the store, which lights the step
 * spines and badges for it (the same path as choosing a run in the logs).
 * While a run is in flight the line shows a pulsing dot instead of counts.
 */

import { memo, useEffect } from 'react'
import { useAppStore } from '@/lib/store'
import { cn } from '@/lib/utils'
import type { Execution, NodeExecution, NodeExecutionStatus } from '@/lib/types'

/** "42s" for seconds, "<1s" for sub-second runs, "" when unknown. */
export function formatRunDuration(durationMs: number | null): string {
  if (durationMs === null || durationMs === undefined) return ''
  if (durationMs < 1000) return '<1s'
  const seconds = durationMs / 1000
  if (seconds < 60) return `${Math.round(seconds) === seconds ? seconds : seconds.toFixed(1)}s`
  const minutes = Math.floor(seconds / 60)
  const rest = Math.round(seconds % 60)
  return rest ? `${minutes}m ${rest}s` : `${minutes}m`
}

const STORY_ORDER: Array<{ key: NodeExecutionStatus; label: string }> = [
  { key: 'success', label: 'ok' },
  { key: 'waiting', label: 'waiting' },
  { key: 'error', label: 'failed' },
  { key: 'timeout', label: 'timed out' },
  { key: 'skipped', label: 'skipped' },
]

/** Counts per outcome, in reading order; steps still in flight are counted separately. */
export function runStoryCounts(nodeExecutions: NodeExecution[]): Array<{ label: string; count: number }> {
  const counts = new Map<NodeExecutionStatus, number>()
  for (const entry of nodeExecutions) counts.set(entry.status, (counts.get(entry.status) ?? 0) + 1)
  const out = STORY_ORDER
    .map(item => ({ label: item.label, count: counts.get(item.key) ?? 0 }))
    .filter(item => item.count > 0)
  const inFlight = (counts.get('running') ?? 0) + (counts.get('pending') ?? 0)
  if (inFlight > 0) out.push({ label: 'running', count: inFlight })
  return out
}

const DOT_CLASS: Record<Execution['status'], string> = {
  pending: 'bg-slate-300',
  running: 'bg-amber-500 animate-pulse',
  waiting: 'bg-violet-500',
  completed: 'bg-emerald-500',
  failed: 'bg-rose-500',
  timeout: 'bg-orange-500',
  cancelled: 'bg-slate-400',
}

export const LastRunStory = memo(function LastRunStory() {
  const selectedWorkflowId = useAppStore(s => s.selectedWorkflowId)
  const executions = useAppStore(s => s.executions)
  const nodeExecutions = useAppStore(s => s.nodeExecutions)
  const fetchExecutions = useAppStore(s => s.fetchExecutions)
  const selectExecution = useAppStore(s => s.selectExecution)
  const fetchNodeExecutions = useAppStore(s => s.fetchNodeExecutions)

  // The canvas loads fresh even when the runs list has not been opened yet.
  useEffect(() => {
    if (selectedWorkflowId) void fetchExecutions(selectedWorkflowId)
  }, [selectedWorkflowId, fetchExecutions])

  const latest = selectedWorkflowId ? executions.find(item => item.workflowId === selectedWorkflowId) : undefined
  const story = latest ? nodeExecutions[latest.id] : undefined
  const counts = latest && story ? runStoryCounts(story) : []
  const duration = formatRunDuration(latest?.durationMs ?? null)
  const live = latest?.status === 'running' || latest?.status === 'pending'

  // Clicking the story selects the run — the same path as choosing it in the logs —
  // which lights the spines and badges for it on the canvas.
  const show = () => {
    if (!latest) return
    selectExecution(latest.id)
    void fetchNodeExecutions(latest.id)
  }

  if (!latest) return null

  return (
    <button
      type="button"
      data-testid="last-run-story"
      onClick={show}
      title={`Last run ${latest.status}${duration ? ` · ${duration}` : ''} — click to show it on the canvas`}
      className="absolute bottom-3 left-14 z-10 flex h-8 max-w-[60vw] items-center gap-1.5 rounded-lg border border-slate-200 bg-white/95 px-2.5 text-[11px] text-slate-600 shadow-sm transition-colors hover:border-emerald-300 hover:text-emerald-700"
    >
      <span className={cn('h-2 w-2 shrink-0 rounded-full', DOT_CLASS[latest.status])} />
      {live ? (
        <span>Run in progress…</span>
      ) : (
        <span className="flex min-w-0 items-center gap-1.5 truncate">
          {counts.map(item => (
            <span key={item.label} className="whitespace-nowrap">
              <b className="font-semibold">{item.count}</b> {item.label}
            </span>
          ))}
          {duration && <span className="whitespace-nowrap text-slate-400">· {duration}</span>}
        </span>
      )}
    </button>
  )
})
