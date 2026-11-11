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

import { useEffect } from 'react'
import { useNodes } from '@xyflow/react'
import { useAppStore } from '@/lib/store'
import { useBlastRadiusStore } from '@/lib/blast-radius'
import { useFlowProjector } from './flow-geometry'

export function BlastRadiusOverlay() {
  const active = useBlastRadiusStore(s => s.active)
  const failedNodeIds = useBlastRadiusStore(s => s.failedNodeIds)
  const impactedNodeIds = useBlastRadiusStore(s => s.impactedNodeIds)
  const retriesById = useBlastRadiusStore(s => s.retriesById)
  const refresh = useBlastRadiusStore(s => s.refresh)
  const definition = useAppStore(s => s.workflowDefinition)
  const flowNodes = useNodes()
  const project = useFlowProjector()

  // Keep the simulation in step with edits so it never describes an old graph.
  useEffect(() => { refresh(definition) }, [definition, refresh])

  if (!active) return null

  const overlays: Array<{ key: string; left: number; top: number; width: number; height: number; kind: 'failed' | 'impacted' }> = []
  for (const node of flowNodes) {
    if (!impactedNodeIds.has(node.id) && !failedNodeIds.has(node.id)) continue
    overlays.push({ key: node.id, ...project.box(node, { width: 110, height: 40 }), kind: failedNodeIds.has(node.id) ? 'failed' : 'impacted' })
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
        >
          {box.kind === 'failed' && (
            <span className="absolute -top-4 left-0 whitespace-nowrap rounded bg-rose-50 px-1 text-[9px] font-medium text-rose-700">
              {retriesById[box.key] > 0 ? `fails after ${retriesById[box.key]} retr${retriesById[box.key] === 1 ? 'y' : 'ies'}, run stops` : 'fails, run stops'}
            </span>
          )}
        </div>
      ))}
    </div>
  )
}
