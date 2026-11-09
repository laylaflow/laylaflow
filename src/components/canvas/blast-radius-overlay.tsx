'use client'

/**
 * Blast radius overlay for the canvas.
 *
 * Differentiator vs n8n / Make / Zapier / Workato / Tray / ActivePieces /
 * Retool: none of them let you ask "what happens if this node fails?"
 * without actually triggering a run. This overlay reads the small
 * dedicated blast-radius store and renders a tinted rectangle over every
 * impacted node, so the user sees the failure blast radius at a glance.
 *
 * Strictly additive: this component is rendered alongside the canvas as a
 * sibling; it does not modify React Flow's internal node rendering. The
 * overlay is purely presentational and pointer-events-none so it never
 * blocks interaction with the canvas underneath.
 */

import { useEffect, useState } from 'react'
import { useReactFlow } from '@xyflow/react'
import { useBlastRadiusStore } from '@/lib/blast-radius'

/**
 * Project a flow-positioned rectangle into screen coordinates using
 * React Flow's `flowToScreenPosition`. Re-runs whenever the viewport
 * changes (pan/zoom) by subscribing to React Flow's transform.
 */
export function BlastRadiusOverlay() {
  const active = useBlastRadiusStore(s => s.active)
  const failedNodeIds = useBlastRadiusStore(s => s.failedNodeIds)
  const impactedNodeIds = useBlastRadiusStore(s => s.impactedNodeIds)

  // Subscribe to React Flow's viewport so the overlay re-renders on pan/zoom.
  // useReactFlow exposes `getViewport` but not a reactive viewport; we use a
  // `useStore` from xyflow instead. Fall back to a window resize listener.
  const { flowToScreenPosition, getNodes } = useReactFlow()
  const [, setTick] = useState(0)

  useEffect(() => {
    // Re-render on any viewport change. The cleanest way without pulling
    // xyflow internals is to listen to the pane's transform via a
    // ResizeObserver on the react-flow pane and a scroll/zoom listener.
    const pane = document.querySelector('.react-flow__pane') as HTMLElement | null
    if (!pane) return
    const parent = pane.parentElement
    if (!parent) return
    const observer = new MutationObserver(() => setTick(t => t + 1))
    // React Flow updates node transforms via inline style mutations on
    // .react-flow__node children; observing the parent catches them.
    observer.observe(parent, { subtree: true, attributes: true, attributeFilter: ['style', 'class'] })
    return () => observer.disconnect()
  }, [])

  if (!active) return null

  const allNodes = getNodes()
  const overlays: Array<{
    key: string
    left: number
    top: number
    width: number
    height: number
    kind: 'failed' | 'impacted'
  }> = []
  for (const node of allNodes) {
    if (!impactedNodeIds.has(node.id) && !failedNodeIds.has(node.id)) continue
    if (!node.width || !node.height) continue
    const screenTopLeft = flowToScreenPosition(node.position)
    overlays.push({
      key: node.id,
      left: screenTopLeft.x,
      top: screenTopLeft.y,
      width: node.width,
      height: node.height,
      kind: failedNodeIds.has(node.id) ? 'failed' : 'impacted',
    })
  }

  return (
    <div className="pointer-events-none absolute inset-0 z-10">
      {overlays.map(box => (
        <div
          key={box.key}
          className={[
            'absolute rounded-lg border-2 transition-colors',
            box.kind === 'failed'
              ? 'border-rose-500 bg-rose-500/10'
              : 'border-amber-400 bg-amber-400/10',
          ].join(' ')}
          style={{
            left: box.left,
            top: box.top,
            width: box.width,
            height: box.height,
          }}
        />
      ))}
    </div>
  )
}
