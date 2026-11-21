'use client'

/**
 * Typed-edges overlay — schema mismatch chips on canvas edges.
 *
 * Differentiator vs n8n / Make / Zapier / Workato / Tray / ActivePieces /
 * Retool: none of them flag type mismatches on the canvas edge itself.
 * LaylaFlow now walks every edge, computes a per-edge type verdict using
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
 * positions and project it with the viewport transform.
 */

import { useState } from 'react'
import { useNodes } from '@xyflow/react'
import { useAppStore } from '@/lib/store'
import { computeEdgeTypeVerdicts, type EdgeTypeVerdict } from '@/lib/typed-ports'
import { AutoFixModal } from './auto-fix-modal'
import { useFlowProjector, nodeCentre } from './flow-geometry'

export function TypedEdgesOverlay() {
  const workflowDefinition = useAppStore(s => s.workflowDefinition)
  const flowNodes = useNodes()
  const project = useFlowProjector()
  // Active auto-fix modal: the edge id + screen position of the chip the
  // user clicked. Null when no modal is open. Strictly additive — this
  // state is local to the overlay; no existing component reads it.
  const [openModal, setOpenModal] = useState<{ edgeId: string; left: number; top: number } | null>(null)

  const verdicts = computeEdgeTypeVerdicts(workflowDefinition)
  const mismatches: EdgeTypeVerdict[] = verdicts.filter(v => v.verdict === 'mismatch')
  if (mismatches.length === 0) return null

  // Build a quick node-id → position map.
  const allNodes = flowNodes
  const byId = new Map(allNodes.map(n => [n.id, n]))

  // Compute the midpoint of each mismatched edge in screen space.
  const chips: Array<{ key: string; left: number; top: number; reason: string }> = []
  for (const v of mismatches) {
    const edge = workflowDefinition.edges.find(e => e.id === v.edgeId)
    if (!edge) continue
    const source = byId.get(edge.source)
    const target = byId.get(edge.target)
    if (!source || !target) continue
    const sourceCentre = nodeCentre(source)
    const targetCentre = nodeCentre(target)
    const screenMid = project.point((sourceCentre.x + targetCentre.x) / 2, (sourceCentre.y + targetCentre.y) / 2)
    chips.push({ key: v.edgeId, left: screenMid.x, top: screenMid.y, reason: v.reason })
  }

  if (chips.length === 0) return null

  return (
    <div className="pointer-events-none absolute inset-0 z-20">
      {chips.map(chip => (
        <button
          key={chip.key}
          type="button"
          onClick={event => { const rect = event.currentTarget.getBoundingClientRect(); setOpenModal({ edgeId: chip.key, left: rect.left, top: rect.top }) }}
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
