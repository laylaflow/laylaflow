'use client'

/**
 * "Recent changes" button — diffs the current working canvas against
 * the last saved version and shows a summary popup.
 *
 * Differentiator vs n8n / Make / Zapier: none of them show "what
 * changed since my last save" on the canvas. FlowPilot already has
 * the visual PR review (Commit 4335d6c) for comparing two versions;
 * this button makes the same diff available to solo users without
 * needing to open the review toolbar.
 *
 * Strictly additive: a new component. Reuses the existing
 * computeWorkflowDiff from src/lib/workflow-diff.ts (Commit 8).
 */

import { useState, useMemo } from 'react'
import { useAppStore } from '@/lib/store'
import { computeWorkflowDiff, type WorkflowDiff } from '@/lib/workflow-diff'
import type { WorkflowDefinition } from '@/lib/types'
import { GitCompare, X, Plus, Minus, Pencil, Move3d } from 'lucide-react'

export function RecentChangesButton() {
  const workflowDefinition = useAppStore(s => s.workflowDefinition)
  const selectedWorkflowId = useAppStore(s => s.selectedWorkflowId)
  const workflowVersions = useAppStore(s => s.workflowVersions)
  const isDirty = useAppStore(s => s.isDirty)
  const [open, setOpen] = useState(false)

  // Get the last saved version's definition.
  const lastSavedVersion = useMemo(() => {
    if (!selectedWorkflowId) return null
    const versions = workflowVersions[selectedWorkflowId] ?? []
    if (versions.length === 0) return null
    // The last saved version is the most recent one (index 0 — the
    // store sorts newest first).
    return versions[0]?.definition ?? null
  }, [selectedWorkflowId, workflowVersions])

  // Compute the diff between the current working definition and the
  // last saved version.
  const diff = useMemo<WorkflowDiff | null>(() => {
    if (!lastSavedVersion) return null
    return computeWorkflowDiff(lastSavedVersion, workflowDefinition)
  }, [lastSavedVersion, workflowDefinition])

  if (!selectedWorkflowId || !isDirty) return null

  const summary = diff?.summary ?? null
  const hasChanges = summary && (summary.added > 0 || summary.removed > 0 || summary.moved > 0 || summary.modified > 0)

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(open => !open)}
        disabled={!hasChanges}
        title={hasChanges ? 'Show what changed since your last save' : 'No changes since last save'}
        className={`absolute bottom-3 right-32 z-20 hidden md:flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs shadow-sm transition-colors ${
          hasChanges
            ? 'border-blue-200 bg-blue-50 text-blue-700 hover:bg-blue-100'
            : 'border-slate-200 bg-white/95 text-slate-400 cursor-default'
        }`}
      >
        <GitCompare className="w-3.5 h-3.5" />
        {hasChanges ? `${summary!.added + summary!.removed + summary!.moved + summary!.modified} changes` : 'No changes'}
      </button>

      {open && hasChanges && (
        <div
          className="fixed bottom-16 right-32 z-40 w-64 rounded-lg border border-slate-200 bg-white p-3 shadow-xl"
        >
          <div className="flex items-center justify-between mb-2">
            <span className="text-xs font-semibold text-slate-700">Changes since last save</span>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="text-slate-400 hover:text-slate-600"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          <div className="flex items-center gap-3 text-[11px] mb-2">
            {summary!.added > 0 && (
              <span className="inline-flex items-center gap-0.5 text-emerald-600">
                <Plus className="h-3 w-3" /> {summary!.added} added
              </span>
            )}
            {summary!.removed > 0 && (
              <span className="inline-flex items-center gap-0.5 text-rose-600">
                <Minus className="h-3 w-3" /> {summary!.removed} removed
              </span>
            )}
            {summary!.modified > 0 && (
              <span className="inline-flex items-center gap-0.5 text-amber-600">
                <Pencil className="h-3 w-3" /> {summary!.modified} modified
              </span>
            )}
            {summary!.moved > 0 && (
              <span className="inline-flex items-center gap-0.5 text-blue-600">
                <Move3d className="h-3 w-3" /> {summary!.moved} moved
              </span>
            )}
          </div>

          {/* Changed node names */}
          {diff && (
            <div className="max-h-40 overflow-y-auto space-y-0.5">
              {Object.values(diff.nodes)
                .filter(n => n.change !== 'unchanged')
                .slice(0, 10)
                .map(n => (
                  <div
                    key={n.nodeId}
                    className={`flex items-center gap-1.5 rounded px-1.5 py-0.5 text-[10px] ${
                      n.change === 'added' ? 'bg-emerald-50 text-emerald-700' :
                      n.change === 'removed' ? 'bg-rose-50 text-rose-700' :
                      n.change === 'moved' ? 'bg-blue-50 text-blue-700' :
                      'bg-amber-50 text-amber-700'
                    }`}
                  >
                    {n.change === 'added' && <Plus className="h-2.5 w-2.5 shrink-0" />}
                    {n.change === 'removed' && <Minus className="h-2.5 w-2.5 shrink-0" />}
                    {n.change === 'moved' && <Move3d className="h-2.5 w-2.5 shrink-0" />}
                    {n.change === 'modified' && <Pencil className="h-2.5 w-2.5 shrink-0" />}
                    <span className="truncate">{n.nodeId}</span>
                  </div>
                ))}
              {Object.values(diff.nodes).filter(n => n.change !== 'unchanged').length > 10 && (
                <p className="text-[10px] text-slate-400 px-1.5 pt-1">
                  +{Object.values(diff.nodes).filter(n => n.change !== 'unchanged').length - 10} more…
                </p>
              )}
            </div>
          )}
        </div>
      )}
    </>
  )
}
