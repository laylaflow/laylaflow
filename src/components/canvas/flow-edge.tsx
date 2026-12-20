'use client'

import { useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from 'react'
import { avoidingConnectorPath, CURVE_MIDPOINT_RATIO, curveCrossesCards, curveGeometry, type CurveOffset } from './flow-geometry'
import { BaseEdge, EdgeLabelRenderer, useReactFlow, useNodesStore, type EdgeProps } from '@xyflow/react'
import { Braces, Copy, Plus, X } from 'lucide-react'
import { toast } from 'sonner'
import { edgePayload, edgeRunState, isTerminalExecution, previewJson } from '@/lib/run-flow'
import { useAppStore } from '@/lib/store'
import { CONNECTOR_FROM, CONNECTOR_TO, CONNECTOR_FAILED, CONNECTOR_TRUE, CONNECTOR_FALSE, CONNECTOR_APPROVED, CONNECTOR_REJECTED, CONNECTOR_ERROR, CONNECTOR_REVIEW } from '@/lib/connector-style'

/** Event the editor listens for: insert a new node in the middle of this connection. */
export const INSERT_ON_EDGE_EVENT = 'laylaflow:insert-on-edge'
export interface InsertOnEdgeDetail { edgeId: string }

const NO_OFFSET: CurveOffset = { x: 0, y: 0 }

/** A connection's saved bend, or no bend when none is stored (or it is malformed). */
function offsetFromData(data: Record<string, unknown> | undefined): CurveOffset {
  const raw = data?.controlOffset as Partial<CurveOffset> | undefined
  return raw && Number.isFinite(raw.x) && Number.isFinite(raw.y) ? { x: raw.x as number, y: raw.y as number } : NO_OFFSET
}

/**
 * Drag a connection's midpoint handle to bend its curve. The curve follows the pointer at any zoom and the bend is
 * saved when the pointer is released. Double-click the handle to return to the default curve.
 */
function useCurveHandle(edgeId: string, stored: CurveOffset) {
  const { getZoom } = useReactFlow()
  const [dragOffset, setDragOffset] = useState<CurveOffset | null>(null)
  const stopRef = useRef<(() => void) | null>(null)
  useEffect(() => () => stopRef.current?.(), [])

  const startDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    event.stopPropagation()
    event.preventDefault()
    stopRef.current?.()
    const originX = event.clientX
    const originY = event.clientY
    const zoom = getZoom() || 1
    let latest: CurveOffset | null = null
    const move = (moment: PointerEvent) => {
      latest = {
        x: stored.x + (moment.clientX - originX) / zoom / CURVE_MIDPOINT_RATIO,
        y: stored.y + (moment.clientY - originY) / zoom / CURVE_MIDPOINT_RATIO,
      }
      setDragOffset(latest)
    }
    const stop = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', stop)
      window.removeEventListener('pointercancel', stop)
      stopRef.current = null
      setDragOffset(null)
      if (latest) useAppStore.getState().setEdgeControlOffset(edgeId, latest)
    }
    stopRef.current = stop
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', stop)
    window.addEventListener('pointercancel', stop)
  }

  const reset = (event: ReactMouseEvent) => {
    event.stopPropagation()
    useAppStore.getState().setEdgeControlOffset(edgeId, NO_OFFSET)
  }

  return { offset: dragOffset ?? stored, dragging: dragOffset !== null, startDrag, reset }
}

type CurveHandle = ReturnType<typeof useCurveHandle>

/** The small draggable dot at a connection's midpoint. */
function CurveHandleDot({ x, y, handle, onHover }: { x: number; y: number; handle: CurveHandle; onHover: (on: boolean) => void }) {
  return (
    <div
      data-testid="edge-curve-handle"
      role="button"
      tabIndex={-1}
      aria-label="Drag to bend this connection. Double-click to reset."
      title="Drag to bend this connection. Double-click to reset."
      className="nodrag nopan absolute h-2.5 w-2.5 cursor-grab rounded-full border border-zinc-900 bg-white shadow-sm active:cursor-grabbing"
      style={{ transform: `translate(-50%, -50%) translate(${x}px, ${y}px)`, pointerEvents: 'all' }}
      onPointerDown={handle.startDrag}
      onDoubleClick={handle.reset}
      onMouseEnter={() => onHover(true)}
      onMouseLeave={() => onHover(false)}
    />
  )
}

/**
 * LaylaFlow's connection line. A smooth curve that fades from the colour of the
 * node it leaves to the colour of the node it enters, with a soft glow, a small
 * chevron into the target port and, on hover or selection, flowing dots plus
 * "insert a step" and "remove" buttons at its midpoint.
 */
export function FlowEdge({ id, source, target, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, label, selected, sourceHandleId, markerEnd, data }: EdgeProps) {
  const [hovered, setHovered] = useState(false)
  const [inspecting, setInspecting] = useState(false)
  const runState = useAppStore(state => {
    const runId = state.selectedExecutionId
    if (!runId) return 'idle' as const
    const status = state.executions.find(item => item.id === runId)?.status
    return edgeRunState(state.nodeExecutions[runId], source, target, !isTerminalExecution(status))
  })
  const runEntries = useAppStore(state => (state.selectedExecutionId ? state.nodeExecutions[state.selectedExecutionId] : undefined))
  // Computed from a stable array so the store selector never returns a fresh object.
  const payload = useMemo(
    () => (inspecting && runState !== 'idle' ? edgePayload(runEntries, source, target) : null),
    [inspecting, runState, runEntries, source, target],
  )
  const flowing = runState === 'flowing'
  const failed = runState === 'failed'
  const skipped = runState === 'skipped'
  const sourceType = useNodesStore(state => state.nodeLookup.get(source)?.type)
  const targetType = useNodesStore(state => state.nodeLookup.get(target)?.type)
  const from = CONNECTOR_FROM
  const branchColor = sourceHandleId === 'true' ? CONNECTOR_TRUE
    : sourceHandleId === 'false' ? CONNECTOR_FALSE
    : sourceHandleId === 'approved' ? CONNECTOR_APPROVED
    : sourceHandleId === 'rejected' ? CONNECTOR_REJECTED
    : sourceHandleId === 'error' ? CONNECTOR_ERROR
    : sourceHandleId === 'needs_review' ? CONNECTOR_REVIEW
    : null
  // A router's outputs are named after their routes, so the line says which route it is.
  const routerRoute = sourceType === 'router' && sourceHandleId && sourceHandleId !== 'source-1' ? sourceHandleId : null
  // Branch identity is visible even when the workflow author has not supplied a custom edge label.
  const branchLabel = sourceHandleId === 'true' ? 'True'
    : sourceHandleId === 'false' ? 'False'
    : sourceHandleId === 'approved' ? 'Approved'
    : sourceHandleId === 'rejected' ? 'Rejected'
    : sourceHandleId === 'error' ? 'Error'
    : sourceHandleId === 'needs_review' ? 'Needs Review'
    : routerRoute
  const to = branchColor || CONNECTOR_TO
  // A smooth curve, bent by the user when they drag its handle. An unbent curve that would cross a card falls back
  // to the rounded right-angle route around the cards, so a connection never runs across a card.
  const canvasNodes = useNodesStore(state => state.nodes)
  const handle = useCurveHandle(id, offsetFromData(data))
  const bentX = handle.offset.x
  const bentY = handle.offset.y
  const bent = bentX !== 0 || bentY !== 0
  const [path, labelX, labelY] = useMemo<[string, number, number]>(() => {
    const curve = curveGeometry(sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition, { x: bentX, y: bentY })
    const curved: [string, number, number] = [curve.path, curve.labelX, curve.labelY]
    if (bent || !curveCrossesCards(curve, canvasNodes, [source, target])) return curved
    return avoidingConnectorPath(sourceX, sourceY, targetX, targetY, canvasNodes, [source, target], 8) ?? curved
  }, [sourceX, sourceY, targetX, targetY, canvasNodes, source, target, sourcePosition, targetPosition, bentX, bentY, bent])
  const active = hovered || selected || handle.dragging
  const lineStroke = failed ? CONNECTOR_FAILED : '#18181b'

  return (
    <g
      tabIndex={0}
      role="group"
      aria-label={`Workflow connection from ${source} to ${target}${branchLabel ? `, ${branchLabel} branch` : ''}`}
      data-testid="flow-edge"
      data-edge-id={id}
      data-selected={selected ? 'true' : 'false'}
      onFocus={() => setHovered(true)}
      onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setHovered(false) }}
      onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); setInspecting(value => !value) } }}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      <BaseEdge id={id} path={path} markerEnd={markerEnd} interactionWidth={24} style={{ stroke: lineStroke, strokeWidth: active || flowing ? 2 : 1.5, ...(skipped ? { opacity: 0.35, strokeDasharray: '4 4' } : {}) }} />
      {flowing && (
        <>
          <circle r={4} fill={to} data-testid="edge-flow-dot"><animateMotion dur="1.1s" repeatCount="indefinite" path={path} /></circle>
          <circle r={4} fill={from}><animateMotion dur="1.1s" begin="0.37s" repeatCount="indefinite" path={path} /></circle>
          <circle r={4} fill={to}><animateMotion dur="1.1s" begin="0.74s" repeatCount="indefinite" path={path} /></circle>
        </>
      )}
      {active && !flowing && (
        <>
          <circle r={3} fill={to}><animateMotion dur="1.8s" repeatCount="indefinite" path={path} /></circle>
        </>
      )}
      <EdgeLabelRenderer>
        {(runState === 'done' || runState === 'failed' || flowing) && !active && (
          <button
            type="button"
            data-testid="edge-data"
            aria-label="Inspect the data on this connection"
            onClick={event => { event.stopPropagation(); setInspecting(open => !open) }}
            className={`nodrag nopan absolute flex h-5 w-5 items-center justify-center rounded-full border bg-white shadow-sm ${failed ? 'border-rose-300 text-rose-600' : 'border-emerald-300 text-emerald-600'}`}
            style={{ transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)`, pointerEvents: 'all' }}
          ><Braces className="h-3 w-3" /></button>
        )}
        {inspecting && !payload && (
          <div
            data-testid="edge-connection-inspector"
            className="nodrag nopan nowheel absolute z-30 w-64 max-w-[80vw] rounded-lg border border-slate-200 bg-white p-3 text-[11px] text-slate-800 shadow-lg"
            style={{ transform: `translate(-50%, 0) translate(${labelX}px, ${labelY + 14}px)`, pointerEvents: 'all' }}
            onClick={event => event.stopPropagation()}
          >
            <div className="mb-2 flex items-center justify-between gap-2">
              <span className="font-semibold text-slate-800">Connection details</span>
              <button type="button" aria-label="Close connection details" className="text-slate-400 hover:text-slate-800" onClick={() => setInspecting(false)}><X className="h-3 w-3" /></button>
            </div>
            <dl className="grid grid-cols-[64px_1fr] gap-x-2 gap-y-1 text-slate-500">
              <dt>From</dt><dd className="truncate font-medium text-slate-800">{source} <span className="font-normal text-slate-400">({sourceType || 'step'})</span></dd>
              <dt>To</dt><dd className="truncate font-medium text-slate-800">{target} <span className="font-normal text-slate-400">({targetType || 'step'})</span></dd>
              <dt>Route</dt><dd className="font-medium text-slate-800">{branchLabel || (label ? String(label) : 'Default')}</dd>
              <dt>Execution</dt><dd className="font-medium capitalize text-slate-800">{runState}</dd>
            </dl>
          </div>
        )}
        {inspecting && payload && (
          <div
            data-testid="edge-payload"
            className="nodrag nopan nowheel absolute z-30 w-72 max-w-[80vw] rounded-lg border border-slate-200 bg-white p-2 text-[11px] text-slate-800 shadow-lg"
            style={{ transform: `translate(-50%, 0) translate(${labelX}px, ${labelY + 14}px)`, pointerEvents: 'all' }}
            onClick={event => event.stopPropagation()}
          >
            <div className="mb-1 flex items-center justify-between gap-2">
              <span className="font-medium text-slate-800">
                Data on this connection
                <span className="ml-1 font-normal text-slate-400">{payload.sourceStatus}{payload.sourceDurationMs != null ? ` · ${payload.sourceDurationMs} ms` : ''}</span>
              </span>
              <span className="flex items-center gap-1">
                <button type="button" aria-label="Copy payload" className="text-slate-400 hover:text-slate-800"
                  onClick={() => { void navigator.clipboard?.writeText(previewJson(payload.output, 1_000_000).text).then(() => toast.success('Payload copied'), () => toast.error('Could not copy')) }}
                ><Copy className="h-3 w-3" /></button>
                <button type="button" aria-label="Close" className="text-slate-400 hover:text-slate-800" onClick={() => setInspecting(false)}><X className="h-3 w-3" /></button>
              </span>
            </div>
            {payload.error && <p className="mb-1 rounded border border-rose-200 bg-rose-50 p-1 text-rose-600">{payload.error}</p>}
            {(() => {
              const preview = previewJson(payload.output)
              return (
                <>
                  <pre className="max-h-48 overflow-auto rounded border border-slate-200 bg-slate-50 p-1.5 font-mono text-[10px] text-slate-800">{preview.text}</pre>
                  {preview.truncated && <p className="mt-1 text-slate-400">Truncated. Use Copy for the full payload.</p>}
                </>
              )
            })()}
          </div>
        )}
        {(label || branchLabel) && !active && (
          <div
            data-testid={branchLabel ? 'edge-branch-label' : 'edge-label'}
            aria-label={branchLabel ? `${branchLabel} branch` : String(label)}
            className={`nodrag nopan pointer-events-none absolute rounded border px-2 py-0.5 font-mono text-[10px] font-semibold ${branchLabel === 'True' || branchLabel === 'Approved' ? 'border-emerald-300 bg-emerald-50 text-emerald-800' : branchLabel === 'False' || branchLabel === 'Rejected' ? 'border-rose-300 bg-rose-50 text-rose-800' : branchLabel === 'Error' || branchLabel === 'Needs Review' ? 'border-amber-300 bg-amber-50 text-amber-800' : 'border-zinc-400 bg-white text-zinc-700'}`}
            style={{ transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)` }}
          >
            {branchLabel || String(label)}
            {branchLabel && label ? <span className="ml-1 font-normal opacity-75">{String(label)}</span> : null}
          </div>
        )}
        {active && !flowing && <CurveHandleDot x={labelX} y={labelY} handle={handle} onHover={setHovered} />}
        {active && !handle.dragging && (
          <div
            className="nodrag nopan absolute flex items-center gap-1 rounded-full border border-slate-200 bg-white p-0.5 shadow-lg"
            style={{ transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY - 22}px)`, pointerEvents: 'all' }}
            onMouseEnter={() => setHovered(true)}
            onMouseLeave={() => setHovered(false)}
          >
            {(branchLabel || label) && <span className="px-1.5 text-[10px] font-semibold text-slate-800">{branchLabel || String(label)}{branchLabel && label ? ` · ${String(label)}` : ''}</span>}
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

/**
 * A plug-in connection between a sub-node and the step it belongs to: a dashed curve, with no insert button, because it
 * is not part of the step flow and nothing can be inserted into it. It bends the same way as a step connection.
 */
export function AttachEdge({ id, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, data, selected, markerEnd }: EdgeProps) {
  const [hovered, setHovered] = useState(false)
  const handle = useCurveHandle(id, offsetFromData(data))
  const bentX = handle.offset.x
  const bentY = handle.offset.y
  // Plug-in links (model, memory, tools) are dashed: they feed an AI step, they are not part of the step order.
  const curve = useMemo(
    () => curveGeometry(sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition, { x: bentX, y: bentY }),
    [sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, bentX, bentY],
  )
  const active = hovered || selected || handle.dragging
  return (
    <g data-testid="attach-edge" data-selected={selected ? 'true' : 'false'} onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)}>
      <BaseEdge id={id} path={curve.path} markerEnd={markerEnd} interactionWidth={22} style={{ stroke: '#18181b', strokeWidth: selected ? 2 : 1.5, strokeDasharray: '4 4' }} />
      {active && (
        <EdgeLabelRenderer>
          <CurveHandleDot x={curve.labelX} y={curve.labelY} handle={handle} onHover={setHovered} />
        </EdgeLabelRenderer>
      )}
    </g>
  )
}

export const flowEdgeTypes = { flow: FlowEdge, attach: AttachEdge }
