'use client'

import { useState } from 'react'
import { BaseEdge, EdgeLabelRenderer, getBezierPath, useStore, type EdgeProps } from '@xyflow/react'
import { Plus, X } from 'lucide-react'
import { getNodeTypeConfig } from '@/lib/node-config'
import { useAppStore } from '@/lib/store'

/** Event the editor listens for: insert a new node in the middle of this connection. */
export const INSERT_ON_EDGE_EVENT = 'flowpilot:insert-on-edge'
export interface InsertOnEdgeDetail { edgeId: string }

const FALLBACK_COLOR = '#64748b'

/**
 * FlowPilot's connection line. A smooth curve that fades from the colour of the
 * node it leaves to the colour of the node it enters, with a soft glow, a small
 * chevron into the target port and, on hover or selection, flowing dots plus
 * "insert a step" and "remove" buttons at its midpoint.
 */
export function FlowEdge({ id, source, target, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, label, selected }: EdgeProps) {
  const [hovered, setHovered] = useState(false)
  const sourceType = useStore(state => state.nodeLookup.get(source)?.type)
  const targetType = useStore(state => state.nodeLookup.get(target)?.type)
  const from = (sourceType && getNodeTypeConfig(sourceType)?.color) || FALLBACK_COLOR
  const to = (targetType && getNodeTypeConfig(targetType)?.color) || FALLBACK_COLOR
  const [path, labelX, labelY] = getBezierPath({ sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition, curvature: 0.4 })
  const gradientId = `flow-edge-${id}`
  const active = hovered || selected

  return (
    <g onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)} data-testid="flow-edge" data-edge-id={id}>
      <defs>
        <linearGradient id={gradientId} gradientUnits="userSpaceOnUse" x1={sourceX} y1={sourceY} x2={targetX} y2={targetY}>
          <stop offset="0%" stopColor={from} />
          <stop offset="100%" stopColor={to} />
        </linearGradient>
      </defs>
      <path d={path} fill="none" stroke={`url(#${gradientId})`} strokeWidth={active ? 9 : 6} strokeOpacity={active ? 0.22 : 0.12} strokeLinecap="round" />
      <BaseEdge id={id} path={path} interactionWidth={28} style={{ stroke: `url(#${gradientId})`, strokeWidth: active ? 3 : 2.5, strokeLinecap: 'round' }} />
      <path d={`M ${targetX - 11} ${targetY - 5} L ${targetX - 3} ${targetY} L ${targetX - 11} ${targetY + 5}`} fill="none" stroke={to} strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" />
      {active && (
        <>
          <circle r={3} fill={to}><animateMotion dur="1.6s" repeatCount="indefinite" path={path} /></circle>
          <circle r={3} fill={from}><animateMotion dur="1.6s" begin="0.8s" repeatCount="indefinite" path={path} /></circle>
        </>
      )}
      <EdgeLabelRenderer>
        {label && !active && (
          <div
            className="nodrag nopan pointer-events-none absolute rounded-full border border-slate-200 bg-white px-2 py-0.5 text-[10px] font-medium text-slate-600 shadow-sm"
            style={{ transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)` }}
          >
            {String(label)}
          </div>
        )}
        {active && (
          <div
            className="nodrag nopan absolute flex items-center gap-1 rounded-full border border-slate-200 bg-white p-0.5 shadow-md"
            style={{ transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)`, pointerEvents: 'all' }}
            onMouseEnter={() => setHovered(true)}
            onMouseLeave={() => setHovered(false)}
          >
            {label && <span className="px-1.5 text-[10px] font-medium text-slate-600">{String(label)}</span>}
            <button
              type="button"
              data-testid="edge-insert"
              aria-label="Insert a step here"
              title="Insert a step here"
              onClick={event => { event.stopPropagation(); window.dispatchEvent(new CustomEvent<InsertOnEdgeDetail>(INSERT_ON_EDGE_EVENT, { detail: { edgeId: id } })) }}
              className="flex h-5 w-5 items-center justify-center rounded-full text-slate-500 transition-colors hover:bg-emerald-500 hover:text-white"
            ><Plus className="h-3 w-3" /></button>
            <button
              type="button"
              data-testid="edge-remove"
              aria-label="Remove this connection"
              title="Remove this connection"
              onClick={event => { event.stopPropagation(); useAppStore.getState().removeEdge(id) }}
              className="flex h-5 w-5 items-center justify-center rounded-full text-slate-500 transition-colors hover:bg-rose-500 hover:text-white"
            ><X className="h-3 w-3" /></button>
          </div>
        )}
      </EdgeLabelRenderer>
    </g>
  )
}

export const flowEdgeTypes = { flow: FlowEdge }
