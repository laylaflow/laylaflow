'use client'

/**
 * Floating toolbar for the failure simulator / blast radius feature.
 *
 * - SimulateFailureButton sits in the canvas toolbar and toggles a simulated
 *   failure on the selected step.
 * - BlastRadiusToolbar shows the result while a simulation is on, with Clear.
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

/** The Simulate failure button of the canvas toolbar: marks the selected step as failed to show what it would stop. */
export function SimulateFailureButton({ className }: { className?: string }) {
  const selectedNodeId = useAppStore(s => s.selectedNodeId)
  const workflowDefinition = useAppStore(s => s.workflowDefinition)
  const toggleNode = useBlastRadiusStore(s => s.toggleNode)
  const failedNodeIds = useBlastRadiusStore(s => s.failedNodeIds)
  const selectedFailed = selectedNodeId ? failedNodeIds.has(selectedNodeId) : false
  return (
    <button
      type="button"
      data-testid="simulate-failure"
      onClick={() => { if (selectedNodeId) toggleNode(selectedNodeId, workflowDefinition) }}
      disabled={!selectedNodeId}
      aria-label={selectedFailed ? 'Clear failure' : 'Simulate failure'}
      title={
        !selectedNodeId
          ? 'Simulate failure: select a step first to see every step it would stop'
          : selectedFailed
            ? 'Clear the simulated failure on this step'
            : 'Simulate failure: mark the selected step as failed and highlight every step it would stop'
      }
      className={cn(className, selectedFailed && '!bg-rose-100 !text-rose-700')}
    >
      <Bomb className="h-4 w-4" />
    </button>
  )
}

/** While a failure is simulated: how many steps failed and how many they stop, with a button to clear it. */
export function BlastRadiusToolbar() {
  const clear = useBlastRadiusStore(s => s.clear)
  const active = useBlastRadiusStore(s => s.active)
  const failedNodeIds = useBlastRadiusStore(s => s.failedNodeIds)
  const impactedCount = useBlastRadiusStore(s => s.impactedNodeIds.size)
  if (!active) return null
  return (
    <div data-testid="blast-radius-summary" className="absolute top-[68px] left-4 z-20 hidden md:flex items-center gap-1 rounded-xl border border-rose-200 bg-white p-1 pl-2 shadow-sm">
      <span className="inline-flex items-center gap-1 text-[11px] text-slate-600">
        <ShieldCheck className="h-3.5 w-3.5 text-emerald-600" />
        Simulated failure: {failedNodeIds.size} failed · {impactedCount - failedNodeIds.size} impacted
      </span>
      <button
        type="button"
        onClick={clear}
        title="Clear the failure simulation"
        aria-label="Clear the failure simulation"
        className="inline-flex items-center rounded-md p-1 text-slate-500 hover:bg-slate-100"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  )
}
