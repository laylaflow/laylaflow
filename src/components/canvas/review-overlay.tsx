'use client'

/**
 * Visual PR review overlay for the canvas.
 *
 * Differentiator vs Workato / n8n / Make / Zapier / Tray / ActivePieces /
 * Retool: none of them highlight added/removed/moved/modified nodes on
 * the canvas. Workato and n8n have version history but no diff view;
 * the others don't have either. This overlay computes a per-node and
 * per-edge diff between the base definition (chosen by the reviewer)
 * and the current head, and renders colored highlights on the canvas:
 *
 *   added     → green border + faint green tint
 *   removed   → red dashed border + faint red tint (rendered at base position)
 *   moved     → blue dashed border
 *   modified  → amber dashed border
 *
 * Strictly additive: a sibling overlay that reads the review-mode store
 * for the base and the app store for the head, computes the diff via
 * computeWorkflowDiff, and projects each diff entry onto screen space
 * using React Flow's `flowToScreenPosition`. No React Flow internals are
 * modified.
 *
 * Removed nodes are tricky because they don't exist in the live canvas,
 * so they have no rendered position to anchor to. We render them at
 * their original base position with the same dashed styling — they'll
 * appear as floating ghost boxes at the spot where the node used to be.
 */

import { useEffect, useState } from 'react'
import { useReactFlow } from '@xyflow/react'
import { useReviewModeStore } from '@/lib/review-mode-store'
import { useAppStore } from '@/lib/store'
import { computeWorkflowDiff, type NodeChange } from '@/lib/workflow-diff'

const CHANGE_STYLES: Record<NodeChange, { border: string; bg: string; label: string; labelColor: string }> = {
  added: { border: 'border-emerald-500', bg: 'bg-emerald-500/10', label: 'added', labelColor: 'text-emerald-700 bg-emerald-50' },
  removed: { border: 'border-rose-500 border-dashed', bg: 'bg-rose-500/10', label: 'removed', labelColor: 'text-rose-700 bg-rose-50' },
  moved: { border: 'border-blue-500 border-dashed', bg: 'bg-blue-500/5', label: 'moved', labelColor: 'text-blue-700 bg-blue-50' },
  modified: { border: 'border-amber-500 border-dashed', bg: 'bg-amber-500/5', label: 'modified', labelColor: 'text-amber-700 bg-amber-50' },
  unchanged: { border: '', bg: '', label: '', labelColor: '' },
}

export function ReviewOverlay() {
  const active = useReviewModeStore(s => s.active)
  const base = useReviewModeStore(s => s.base)
  const head = useAppStore(s => s.workflowDefinition)
  const { flowToScreenPosition, getNodes } = useReactFlow()
  const [, setTick] = useState(0)

  // Re-render on pan/zoom via the same MutationObserver trick used by the
  // other overlays so the highlight boxes stay aligned with the nodes.
  useEffect(() => {
    if (!active) return
    const pane = document.querySelector('.react-flow__pane') as HTMLElement | null
    const parent = pane?.parentElement
    if (!parent) return
    const observer = new MutationObserver(() => setTick(t => t + 1))
    observer.observe(parent, { subtree: true, attributes: true, attributeFilter: ['style', 'class'] })
    return () => observer.disconnect()
  }, [active])

  if (!active || !base) return null

  const diff = computeWorkflowDiff(base, head)
  const allNodes = getNodes()
  const liveById = new Map(allNodes.map(n => [n.id, n]))

  // Build overlay boxes for every node diff entry that is not unchanged.
  type Box = { key: string; left: number; top: number; width: number; height: number; change: NodeChange; changedKeys?: string[] }
  const boxes: Box[] = []
  for (const [nodeId, entry] of Object.entries(diff.nodes)) {
    if (entry.change === 'unchanged') continue
    // Live nodes have a width/height once React Flow has measured them;
    // removed nodes won't, so we use a fallback 180x60 estimate that
    // matches the typical node body.
    const live = liveById.get(nodeId)
    const position = entry.change === 'removed'
      ? (entry.basePosition ?? { x: 0, y: 0 })
      : (live?.position ?? entry.headPosition ?? { x: 0, y: 0 })
    const width = live?.width ?? 180
    const height = live?.height ?? 60
    const screenTopLeft = flowToScreenPosition(position)
    boxes.push({
      key: nodeId,
      left: screenTopLeft.x,
      top: screenTopLeft.y,
      width,
      height,
      change: entry.change,
      changedKeys: entry.changedKeys,
    })
  }

  if (boxes.length === 0) return null

  return (
    <div className="pointer-events-none absolute inset-0 z-10">
      {boxes.map(box => {
        const style = CHANGE_STYLES[box.change]
        return (
          <div
            key={box.key}
            title={
              box.change === 'modified' && box.changedKeys?.length
                ? `Modified — changed fields: ${box.changedKeys.join(', ')}`
                : box.change === 'moved'
                  ? `Moved from ${JSON.stringify(diff.nodes[box.key]?.basePosition)} to ${JSON.stringify(diff.nodes[box.key]?.headPosition)}`
                  : style.label
            }
            className={`absolute rounded-lg border-2 ${style.border} ${style.bg}`}
            style={{ left: box.left, top: box.top, width: box.width, height: box.height }}
          >
            <span className={`absolute -top-3 left-1 inline-flex items-center rounded px-1 py-px text-[9px] font-medium ${style.labelColor}`}>
              {style.label}
              {box.change === 'modified' && box.changedKeys?.length
                ? ` · ${box.changedKeys.length} field${box.changedKeys.length === 1 ? '' : 's'}`
                : ''}
            </span>
          </div>
        )
      })}
    </div>
  )
}
