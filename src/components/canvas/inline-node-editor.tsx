'use client'

/**
 * Inline node editor — Zapier killer.
 *
 * Differentiator vs Zapier / Make / n8n / Workato / Tray / ActivePieces /
 * Retool: every one of those forces users to diagram on a canvas but
 * configure inside a separate vertical sidebar — a major context-switch.
 * FlowPilot now lets users double-click a node to expand its
 * configuration inline on the canvas, with the same UI the sidebar would
 * show, mounted via the existing PropertyPanel component (no UI
 * duplication).
 *
 * Strictly additive: a sibling overlay that reads the inline-expansion
 * store for the expanded node id and the app store for the node
 * position. Renders the existing PropertyPanel inside a popover
 * positioned next to the expanded node. The right sidebar still works
 * unchanged (augment, not replace); users can use either. No existing
 * code is modified.
 *
 * Closing affordances:
 *  - Escape key
 *  - Click outside the popover (we use a backdrop overlay)
 *  - The node was deleted (the editor auto-closes when the node id is
 *    no longer in the workflow definition)
 */

import { useEffect, useState } from 'react'
import { useReactFlow } from '@xyflow/react'
import { useAppStore } from '@/lib/store'
import { useInlineExpansionStore } from '@/lib/inline-expansion-store'
import { PropertyPanel } from './property-panel'
import { X } from 'lucide-react'

export function InlineNodeEditor() {
  const expandedNodeId = useInlineExpansionStore(s => s.expandedNodeId)
  const collapse = useInlineExpansionStore(s => s.collapse)
  const workflowDefinition = useAppStore(s => s.workflowDefinition)
  const setSelectedNode = useAppStore(s => s.setSelectedNode)
  const { flowToScreenPosition, getNodes } = useReactFlow()
  const [, setTick] = useState(0)

  // Re-render on pan/zoom via the same MutationObserver trick used by
  // the other overlays so the popover stays anchored to the node.
  useEffect(() => {
    if (!expandedNodeId) return
    const pane = document.querySelector('.react-flow__pane') as HTMLElement | null
    const parent = pane?.parentElement
    if (!parent) return
    const observer = new MutationObserver(() => setTick(t => t + 1))
    observer.observe(parent, { subtree: true, attributes: true, attributeFilter: ['style', 'class'] })
    return () => observer.disconnect()
  }, [expandedNodeId])

  // Close on Escape.
  useEffect(() => {
    if (!expandedNodeId) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') collapse() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [expandedNodeId, collapse])

  // Auto-close if the node was deleted while expanded.
  useEffect(() => {
    if (!expandedNodeId) return
    if (!workflowDefinition.nodes.some(n => n.id === expandedNodeId)) {
      collapse()
    }
  }, [expandedNodeId, workflowDefinition.nodes, collapse])

  // When expanding, select the node so the existing PropertyPanel (which
  // reads selectedNodeId from the store) renders the right config. This
  // is purely additive — the sidebar will also show the node, which is
  // fine; users can use either.
  useEffect(() => {
    if (expandedNodeId) setSelectedNode(expandedNodeId)
  }, [expandedNodeId, setSelectedNode])

  if (!expandedNodeId) return null

  // Find the live node to get its current screen-space position.
  const allNodes = getNodes()
  const liveNode = allNodes.find(n => n.id === expandedNodeId)
  if (!liveNode) return null

  // Position the popover to the right of the node, with a small gap.
  // Clamp inside the viewport so it never overflows.
  const nodeWidth = liveNode.width ?? 180
  const nodeHeight = liveNode.height ?? 60
  const nodeTopLeft = flowToScreenPosition(liveNode.position)
  const popoverWidth = 360
  const popoverMaxHeight = 480
  const gap = 12

  // Prefer to the right of the node; if there isn't room, fall back to
  // the left. If neither fits, place it below.
  let left: number
  if (nodeTopLeft.x + nodeWidth + gap + popoverWidth < window.innerWidth - 8) {
    left = nodeTopLeft.x + nodeWidth + gap
  } else if (nodeTopLeft.x - gap - popoverWidth > 8) {
    left = nodeTopLeft.x - gap - popoverWidth
  } else {
    left = Math.max(8, Math.min(nodeTopLeft.x, window.innerWidth - popoverWidth - 8))
  }
  // Vertically center on the node, clamped.
  const nodeCenterY = nodeTopLeft.y + nodeHeight / 2
  const top = Math.max(8, Math.min(nodeCenterY - popoverMaxHeight / 2, window.innerHeight - popoverMaxHeight - 8))

  return (
    <>
      {/* Backdrop catches outside clicks and dims the rest of the canvas
          so the inline editor visually pops. pointer-events-auto so the
          click actually hits the backdrop. */}
      <div
        className="fixed inset-0 z-40 bg-slate-900/20 backdrop-blur-[1px]"
        onClick={collapse}
        aria-hidden
      />
      {/* The popover itself. pointer-events-auto so the user can
          interact with the PropertyPanel inside it. */}
      <div
        role="dialog"
        aria-label={`Inline editor for node ${expandedNodeId}`}
        className="fixed z-50 rounded-lg border border-slate-200 bg-white shadow-2xl flex flex-col overflow-hidden animate-in fade-in-0 zoom-in-95 duration-150"
        style={{
          left,
          top,
          width: popoverWidth,
          maxHeight: popoverMaxHeight,
        }}
        onClick={e => e.stopPropagation()}
      >
        {/* Inline editor toolbar */}
        <div className="flex items-center justify-between px-3 py-2 border-b border-slate-200 bg-slate-50">
          <span className="text-xs font-semibold text-slate-700">Inline editor</span>
          <button
            type="button"
            onClick={collapse}
            className="text-slate-400 hover:text-slate-600"
            aria-label="Close inline editor"
            title="Close (Escape)"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
        {/* The existing PropertyPanel renders the actual configuration
            UI. It reads from the app store's selectedNodeId (which we
            just set to the expanded node), so no extra wiring needed. */}
        <div className="flex-1 overflow-y-auto">
          <PropertyPanel className="h-auto !border-0 !shadow-none !bg-transparent" />
        </div>
      </div>
    </>
  )
}
