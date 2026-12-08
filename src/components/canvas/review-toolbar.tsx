'use client'

/**
 * Visual PR review toolbar.
 *
 * Opened from "Review changes" in the ⋮ menu of the canvas top bar, and kept
 * open while a review is running. It reads the workflowVersions store and the
 * review-mode store. When the user picks a version, it starts a review
 * session that the ReviewOverlay renders. No existing UI is modified.
 *
 * The toolbar also shows a summary count of changes (added / removed /
 * modified / moved) once review is active, and a small legend so the
 * reviewer understands the colors.
 */

import { useEffect, useMemo, useState } from 'react'
import { TOGGLE_REVIEW_EVENT } from '@/lib/canvas-events'
import { GitCompare, X, Plus, Minus, Pencil, Move3d } from 'lucide-react'
import { useAppStore } from '@/lib/store'
import { useReviewModeStore } from '@/lib/review-mode-store'
import { computeWorkflowDiff } from '@/lib/workflow-diff'
import { cn } from '@/lib/utils'
import { formatDistanceToNow } from 'date-fns'

export function ReviewToolbar() {
  const selectedWorkflowId = useAppStore(s => s.selectedWorkflowId)
  const workflowVersions = useAppStore(s => s.workflowVersions)
  const head = useAppStore(s => s.workflowDefinition)
  const active = useReviewModeStore(s => s.active)
  const baseLabel = useReviewModeStore(s => s.baseLabel)
  const base = useReviewModeStore(s => s.base)
  const start = useReviewModeStore(s => s.start)
  const stop = useReviewModeStore(s => s.stop)

  const [open, setOpen] = useState(false)
  useEffect(() => {
    const toggle = () => setOpen(value => !value)
    window.addEventListener(TOGGLE_REVIEW_EVENT, toggle)
    return () => window.removeEventListener(TOGGLE_REVIEW_EVENT, toggle)
  }, [])

  const versions = selectedWorkflowId ? workflowVersions[selectedWorkflowId] ?? [] : []

  // Live diff summary once review is active.
  const summary = useMemo(() => {
    if (!active || !base) return null
    return computeWorkflowDiff(base, head).summary
  }, [active, base, head])

  const handlePickVersion = (versionIndex: number) => {
    const v = versions[versionIndex]
    if (!v) return
    start(v.definition, `v${v.version} · ${v.createdAt ? formatDistanceToNow(new Date(v.createdAt), { addSuffix: true }) : 'unknown date'}`)
  }

  if (!open && !active) return null

  return (
    <div data-testid="review-panel" className="absolute top-4 right-4 z-20 hidden md:flex flex-col gap-1 rounded-lg border border-slate-200 bg-white/95 p-1 shadow-sm">
      <div className="flex items-center gap-1 px-1">
        <GitCompare className="h-3.5 w-3.5 text-slate-500" />
        <span className="text-[10px] font-semibold text-slate-700">Review</span>
        {(active || open) && (
          <button
            type="button"
            onClick={() => { if (active) stop(); setOpen(false) }}
            title={active ? 'Exit review mode' : 'Close'}
            className="ml-auto text-slate-400 hover:text-slate-600"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      {!active ? (
        <div className="flex flex-col gap-0.5 max-h-40 overflow-y-auto">
          {versions.length === 0 ? (
            <span className="px-1 py-0.5 text-[10px] text-slate-400">
              {selectedWorkflowId ? 'No saved versions yet' : 'Select a workflow'}
            </span>
          ) : (
            versions.slice(0, 10).map((v, i) => (
              <button
                key={`${v.version}-${i}`}
                type="button"
                onClick={() => handlePickVersion(i)}
                className="text-left rounded px-1 py-0.5 text-[10px] text-slate-600 hover:bg-slate-100"
                title={`Compare current canvas against v${v.version}`}
              >
                <span className="font-mono">v{v.version}</span>
                {' · '}
                {v.createdAt ? formatDistanceToNow(new Date(v.createdAt), { addSuffix: true }) : 'unknown'}
              </button>
            ))
          )}
        </div>
      ) : (
        <div className="flex flex-col gap-1 px-1">
          <span className="text-[9px] text-slate-400" title={baseLabel}>
            Comparing against {baseLabel}
          </span>
          {summary && (
            <div className="flex items-center gap-2 text-[10px]">
              <span className="inline-flex items-center gap-0.5 text-emerald-700" title={`${summary.added} node(s) added`}>
                <Plus className="h-3 w-3" /> {summary.added}
              </span>
              <span className="inline-flex items-center gap-0.5 text-rose-700" title={`${summary.removed} node(s) removed`}>
                <Minus className="h-3 w-3" /> {summary.removed}
              </span>
              <span className="inline-flex items-center gap-0.5 text-amber-700" title={`${summary.modified} node(s) modified`}>
                <Pencil className="h-3 w-3" /> {summary.modified}
              </span>
              <span className="inline-flex items-center gap-0.5 text-blue-700" title={`${summary.moved} node(s) moved`}>
                <Move3d className="h-3 w-3" /> {summary.moved}
              </span>
            </div>
          )}
          {/* Legend */}
          <div className="mt-0.5 flex flex-col gap-0.5 text-[9px] text-slate-500 border-t border-slate-100 pt-1">
            <LegendRow className="border-emerald-500 bg-emerald-500/10" label="added" />
            <LegendRow className="border-rose-500 border-dashed bg-rose-500/10" label="removed" />
            <LegendRow className="border-amber-500 border-dashed bg-amber-500/5" label="modified" />
            <LegendRow className="border-blue-500 border-dashed bg-blue-500/5" label="moved" />
          </div>
        </div>
      )}
    </div>
  )
}

function LegendRow({ className, label }: { className: string; label: string }) {
  return (
    <div className="flex items-center gap-1">
      <div className={cn('h-2 w-3 rounded-sm border', className)} />
      <span>{label}</span>
    </div>
  )
}
