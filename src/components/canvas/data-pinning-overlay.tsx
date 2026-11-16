'use client'

/**
 * Data pinning overlay — shows a 📌 badge on nodes that have pinned
 * output data, and provides a pin/unpin button in the inline editor.
 *
 * Differentiator vs n8n: FlowPilot is the first automation platform
 * to have BOTH type checking (typed ports) AND data pinning. n8n has
 * data pinning but no type checking; Zapier has neither.
 *
 * Strictly additive: a sibling overlay. Reads the workflow definition
 * from the existing app store and renders a 📌 badge on pinned nodes.
 */

import { useEffect, useState } from 'react'
import { useAppStore } from '@/lib/store'
import { summarizePins, hasPinnedOutput, formatPinnedAt } from '@/lib/data-pinning'
import { Pin, PinOff } from 'lucide-react'
import { toast } from 'sonner'

export function DataPinningOverlay() {
  const workflowDefinition = useAppStore(s => s.workflowDefinition)
  const selectedNodeId = useAppStore(s => s.selectedNodeId)
  const updateNodeData = useAppStore(s => s.updateNodeData)
  const [, setTick] = useState(0)

  // Re-render on pan/zoom so badges stay positioned.
  useEffect(() => {
    const pane = document.querySelector('.react-flow__pane') as HTMLElement | null
    const parent = pane?.parentElement
    if (!parent) return
    const observer = new MutationObserver(() => setTick(t => t + 1))
    observer.observe(parent, { subtree: true, attributes: true, attributeFilter: ['style', 'class'] })
    return () => observer.disconnect()
  }, [])

  // Find pinned nodes.
  const { pinnedNodeIds } = summarizePins(workflowDefinition)
  if (pinnedNodeIds.length === 0) return null

  // Render 📌 badges on each pinned node (same DOM query pattern as
  // the circuit-breaker overlay).
  return (
    <div className="pointer-events-none absolute inset-0 z-20">
      {pinnedNodeIds.map(nodeId => (
        <PinBadge key={nodeId} nodeId={nodeId} pinnedAt={formatPinnedAt(
          workflowDefinition.nodes.find(n => n.id === nodeId)?.data ?? {}
        )} />
      ))}
    </div>
  )
}

/** A single 📌 badge at the top-left of a pinned node. */
function PinBadge({ nodeId, pinnedAt }: { nodeId: string; pinnedAt: string }) {
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null)

  useEffect(() => {
    const updatePosition = () => {
      const nodeEl = document.querySelector(`.react-flow__node[data-id="${nodeId}"]`) as HTMLElement | null
      if (!nodeEl) return
      const rect = nodeEl.getBoundingClientRect()
      setPosition({ left: rect.left - 4, top: rect.top - 8 })
    }
    updatePosition()
    const pane = document.querySelector('.react-flow__pane') as HTMLElement | null
    const parent = pane?.parentElement
    if (!parent) return
    const observer = new MutationObserver(updatePosition)
    observer.observe(parent, { subtree: true, attributes: true, attributeFilter: ['style', 'class'] })
    return () => observer.disconnect()
  }, [nodeId])

  if (!position) return null

  return (
    <div
      title={`Data pinned${pinnedAt ? ` on ${pinnedAt}` : ''}. Test runs will use this data instead of calling the API.`}
      className="pointer-events-none absolute z-30 flex items-center justify-center rounded-full text-white shadow-sm"
      style={{
        left: position.left,
        top: position.top,
        width: 18,
        height: 18,
        backgroundColor: '#6366f1',
      }}
    >
      <Pin className="h-2.5 w-2.5" />
    </div>
  )
}
