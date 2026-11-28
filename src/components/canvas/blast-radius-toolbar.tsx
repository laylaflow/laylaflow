'use client'

/**
 * Floating toolbar for the failure simulator / blast radius feature.
 *
 * Strictly additive: this is a separate floating panel rendered alongside
 * the existing canvas toolbar. It does not modify or replace any existing
 * toolbar. It exposes two actions:
 * - "Simulate failure" on the currently-selected node (toggles it on/off)
 * - "Clear" the entire overlay
 *
 * The toolbar reads `selectedNodeId` from the main app store (already
 * exposed for the property panel) and `workflowDefinition` (already exposed
 * for the canvas). It writes only to the dedicated blast-radius store, so
 * no existing state is mutated.
 */

import { useBlastRadiusStore } from '@/lib/blast-radius'
import { useAppStore } from '@/lib/store'
import { Bomb, X, ShieldCheck } from 'lucide-react'
import { cn } from '@/lib/utils'

export function BlastRadiusToolbar() {
  const selectedNodeId = useAppStore(s => s.selectedNodeId)
  const workflowDefinition = useAppStore(s => s.workflowDefinition)
  const toggleNode = useBlastRadiusStore(s => s.toggleNode)
  const clear = useBlastRadiusStore(s => s.clear)
  const active = useBlastRadiusStore(s => s.active)
  const failedNodeIds = useBlastRadiusStore(s => s.failedNodeIds)
  const impactedCount = useBlastRadiusStore(s => s.impactedNodeIds.size)

  const selectedFailed = selectedNodeId ? failedNodeIds.has(selectedNodeId) : false

  const handleSimulate = () => {
    if (!selectedNodeId) return
    toggleNode(selectedNodeId, workflowDefinition)
  }

  return (
    <div className="absolute top-12 left-3 z-20 hidden md:flex items-center gap-1 rounded-lg border border-slate-200 bg-white/95 p-1 shadow-sm">
      <button
        type="button"
        onClick={handleSimulate}
        disabled={!selectedNodeId}
        title={
          !selectedNodeId
            ? 'Select a node first, then mark it as simulated-failed to see the blast radius'
            : selectedFailed
              ? 'Clear simulated failure on this node'
              : 'Mark the selected node as simulated-failed and highlight every downstream node that will be affected'
        }
        className={cn(
          'inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs transition-colors',
          'disabled:cursor-not-allowed disabled:opacity-40',
          selectedFailed
            ? 'bg-rose-100 text-rose-700 hover:bg-rose-200'
            : 'text-slate-700 hover:bg-slate-100',
        )}
      >
        <Bomb className="h-3.5 w-3.5" />
        {selectedFailed ? 'Clear failure' : 'Simulate failure'}
      </button>
      {active && (
        <>
          <span className="mx-1 h-4 w-px bg-slate-200" />
          <span className="inline-flex items-center gap-1 px-1 text-[10px] text-slate-500">
            <ShieldCheck className="h-3 w-3 text-emerald-600" />
            {failedNodeIds.size} failed · {impactedCount - failedNodeIds.size} impacted
          </span>
          <button
            type="button"
            onClick={clear}
            title="Clear the entire failure simulation overlay"
            className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-xs text-slate-500 hover:bg-slate-100"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </>
      )}
    </div>
  )
}
