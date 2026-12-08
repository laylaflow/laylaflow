'use client'

/**
 * On-canvas execution status badge and status spine.
 *
 * LaylaFlow overlays the per-node status (success / error / running /
 * skipped / waiting / pending / timeout) directly on the canvas node, so
 * you can see at a glance which branch of the workflow failed, which is
 * still running, and which was skipped — without leaving the editor.
 *
 * Two surfaces read the same store state:
 *  - the circular badge at the node's top-right corner (glyph + color);
 *  - the node's left spine, which switches from the step-type color to the
 *    run-state color while an execution is selected ("calm canvas, loud state").
 *
 * The badge reads the store's `nodeExecutions[selectedExecutionId]` map
 * and looks up the latest entry for this node. No backend changes are
 * needed: LaylaFlow already records per-node executions and exposes them
 * via `fetchNodeExecutions`.
 */

import { memo, useMemo } from 'react'
import { useAppStore } from '@/lib/store'
import { type NodeExecutionStatus } from '@/lib/types'
import { cn } from '@/lib/utils'

interface StatusStyle {
  label: string
  bg: string
  text: string
  ring: string
  glyph: string
  /** Pulsing dot for in-flight states. */
  pulse?: boolean
}

const STATUS_STYLES: Record<NodeExecutionStatus, StatusStyle> = {
  success: { label: 'Success', bg: 'bg-emerald-500', text: 'text-white', ring: 'ring-emerald-500/30', glyph: '✓' },
  error: { label: 'Error', bg: 'bg-rose-500', text: 'text-white', ring: 'ring-rose-500/30', glyph: '✗' },
  running: { label: 'Running', bg: 'bg-amber-500', text: 'text-white', ring: 'ring-amber-500/30', glyph: '●', pulse: true },
  waiting: { label: 'Waiting', bg: 'bg-violet-500', text: 'text-white', ring: 'ring-violet-500/30', glyph: '⌛' },
  skipped: { label: 'Skipped', bg: 'bg-slate-400', text: 'text-white', ring: 'ring-slate-400/30', glyph: '⊘' },
  pending: { label: 'Pending', bg: 'bg-slate-300', text: 'text-slate-700', ring: 'ring-slate-300/30', glyph: '◔' },
  timeout: { label: 'Timeout', bg: 'bg-orange-500', text: 'text-white', ring: 'ring-orange-500/30', glyph: '⏱' },
}

export interface ExecutionStatusBadgeProps {
  /** Canvas node id whose execution status we want to surface. */
  nodeId: string
}

/**
 * Pick the most informative status for a node from its execution entries.
 * The store returns an array per execution; we want the most recent final
 * state, or the in-flight state if any is still active.
 */
export function pickStatus(entries: { status: NodeExecutionStatus }[] | undefined): NodeExecutionStatus | null {
  if (!entries || entries.length === 0) return null
  // In-flight states override terminal states because they are newer.
  const inFlight = entries.find(e => e.status === 'running' || e.status === 'waiting' || e.status === 'pending')
  if (inFlight) return inFlight.status
  // Otherwise take the latest entry (last in the array).
  return entries[entries.length - 1].status
}

/**
 * Spine colors: the run-state accent a step's left spine takes while an
 * execution is selected. Same palette as STATUS_STYLES, as plain colors,
 * because the spine is painted with an inline style (the step-type color
 * is a hex from the node config, not a Tailwind class).
 */
export const STATUS_SPINE_COLOR: Record<NodeExecutionStatus, string> = {
  success: '#10b981',
  error: '#f43f5e',
  running: '#f59e0b',
  waiting: '#8b5cf6',
  skipped: '#94a3b8',
  pending: '#cbd5e1',
  timeout: '#f97316',
}

/**
 * Pure resolver for a step's left spine accent: with a live status the
 * spine speaks the run state (pulsing while in flight); without one it
 * falls back to the step-type color, keeping the calm-canvas default.
 */
export function spineAccentColor(status: NodeExecutionStatus | null, fallback: string): { color: string; pulse: boolean } {
  if (!status) return { color: fallback, pulse: false }
  return { color: STATUS_SPINE_COLOR[status], pulse: status === 'running' }
}

/** Shared store read for both status surfaces (badge and spine). */
export function useNodeExecutionStatus(nodeId: string): NodeExecutionStatus | null {
  const selectedExecutionId = useAppStore(s => s.selectedExecutionId)
  const nodeExecutions = useAppStore(s => s.nodeExecutions)
  return useMemo(() => {
    if (!selectedExecutionId) return null
    const entries = nodeExecutions[selectedExecutionId]
    if (!entries) return null
    return pickStatus(entries.filter(e => e.nodeId === nodeId))
  }, [selectedExecutionId, nodeExecutions, nodeId])
}

function ExecutionStatusBadgeImpl({ nodeId }: ExecutionStatusBadgeProps) {
  const status = useNodeExecutionStatus(nodeId)

  if (!status) return null
  const style = STATUS_STYLES[status]

  return (
    <span
      title={`Execution status: ${style.label}`}
      aria-label={`Execution status: ${style.label}`}
      className={cn(
        'absolute -top-1.5 -right-1.5 z-10 inline-flex h-4 w-4 items-center justify-center rounded-full text-[9px] font-bold ring-2 ring-white shadow-sm',
        style.bg,
        style.text,
        style.ring,
        style.pulse && 'animate-pulse',
      )}
    >
      {style.glyph}
    </span>
  )
}

export const ExecutionStatusBadge = memo(ExecutionStatusBadgeImpl)
ExecutionStatusBadge.displayName = 'ExecutionStatusBadge'
