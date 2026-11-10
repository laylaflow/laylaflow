'use client'

/**
 * Typed-edges overlay — schema mismatch chips on canvas edges.
 *
 * Differentiator vs n8n / Make / Zapier / Workato / Tray / ActivePieces /
 * Retool: none of them flag type mismatches on the canvas edge itself.
 * FlowPilot now walks every edge, computes a per-edge type verdict using
 * the typed-ports registry, and renders a small red badge on every
 * incompatible edge with a tooltip explaining the mismatch ("Expected
 * email, source emits ai_response").
 *
 * Strictly additive: a sibling overlay that reads the workflow definition
 * from the existing app store and computes the verdicts client-side. No
 * React Flow internals are modified; we attach overlay markers using
 * React Flow's `MarkerType` via the existing edges, or render a small
 * pill in the middle of the edge using screen-space projection. We pick
 * the latter so we never touch React Flow's edge config.
 *
 * React Flow exposes `getEdges()` which gives us the rendered edge mid-
 * point via `edge.data` after layout; for nodes we already have positions
 * in the store. We compute the midpoint from the source and target node
 * positions and project it through `flowToScreenPosition`.
 */

import { useEffect, useState } from 'react'
import { useReactFlow } from '@xyflow/react'
import { useAppStore } from '@/lib/store'
import { computeEdgeTypeVerdicts, type EdgeTypeVerdict } from '@/lib/typed-ports'
import { AutoFixModal } from './auto-fix-modal'

export function TypedEdgesOverlay() {
  const workflowDefinition = useAppStore(s => s.workflowDefinition)
  const { flowToScreenPosition, getNodes } = useReactFlow()
  const [, setTick] = useState(0)
  // Active auto-fix modal: the edge id + screen position of the chip the
  // user clicked. Null when no modal is open. Strictly additive — this
  // state is local to the overlay; no existing component reads it.
  const [openModal, setOpenModal] = useState<{ edgeId: string; left: number; top: number } | null>(null)

  // Re-render on pan/zoom by observing style mutations on the react-flow
  // pane (same trick used by blast-radius-overlay). This keeps the badge
  // aligned with the edge during interaction.
  useEffect(() => {
    const pane = document.querySelector('.react-flow__pane') as HTMLElement | null
    const parent = pane?.parentElement
    if (!parent) return
    const observer = new MutationObserver(() => setTick(t => t + 1))
    observer.observe(parent, { subtree: true, attributes: true, attributeFilter: ['style', 'class'] })
    return () => observer.disconnect()
  }, [])

  const verdicts = computeEdgeTypeVerdicts(workflowDefinition)
  const mismatches: EdgeTypeVerdict[] = verdicts.filter(v => v.verdict === 'mismatch')
  if (mismatches.length === 0) return null

  // Build a quick node-id → position map.
  const allNodes = getNodes()
  const byId = new Map(allNodes.map(n => [n.id, n]))

  // Compute the midpoint of each mismatched edge in screen space.
  const chips: Array<{ key: string; left: number; top: number; reason: string }> = []
  for (const v of mismatches) {
    const edge = workflowDefinition.edges.find(e => e.id === v.edgeId)
    if (!edge) continue
    const source = byId.get(edge.source)
    const target = byId.get(edge.target)
    if (!source || !target) continue
    // Project node centers to screen, then average. Use the node's measured
    // width/height when available (post-layout) for a true center; fall
    // back to a 80x40 node estimate so the chip still appears before layout.
    const sw = source.width ?? 80
    const sh = source.height ?? 40
    const tw = target.width ?? 80
    const th = target.height ?? 40
    const sourceCenter = { x: source.position.x + sw / 2, y: source.position.y + sh / 2 }
    const targetCenter = { x: target.position.x + tw / 2, y: target.position.y + th / 2 }
    const mid = { x: (sourceCenter.x + targetCenter.x) / 2, y: (sourceCenter.y + targetCenter.y) / 2 }
    const screenMid = flowToScreenPosition(mid)
    chips.push({ key: v.edgeId, left: screenMid.x, top: screenMid.y, reason: v.reason })
  }

  if (chips.length === 0) return null

  return (
    <div className="pointer-events-none absolute inset-0 z-20">
      {chips.map(chip => (
        <button
          key={chip.key}
          type="button"
          onClick={() => setOpenModal({ edgeId: chip.key, left: chip.left, top: chip.top })}
          title={`Type mismatch — ${chip.reason}. Click to auto-fix or map fields manually.`}
          aria-label={`Type mismatch on this edge: ${chip.reason}. Click to fix.`}
          className="pointer-events-auto absolute -translate-x-1/2 -translate-y-1/2 inline-flex items-center gap-1 rounded-full border border-rose-300 bg-white px-1.5 py-0.5 text-[9px] font-medium text-rose-700 shadow-sm hover:bg-rose-50 hover:border-rose-400 cursor-pointer transition-colors"
          style={{ left: chip.left, top: chip.top }}
        >
          <span aria-hidden className="inline-block h-1.5 w-1.5 rounded-full bg-rose-500" />
          Mismatch
        </button>
      ))}
      {openModal && (
        <AutoFixModal
          edgeId={openModal.edgeId}
          anchorLeft={openModal.left}
          anchorTop={openModal.top}
          onClose={() => setOpenModal(null)}
        />
      )}
    </div>
  )
}
