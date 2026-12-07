'use client'

import { useMemo, useState } from 'react'
import { BaseEdge, EdgeLabelRenderer, getBezierPath, getSmoothStepPath, useReactFlow, useStore, type EdgeProps } from '@xyflow/react'
import { Braces, Copy, Plus, RotateCcw, X } from 'lucide-react'
import { toast } from 'sonner'
import { edgePayload, edgeRunState, isTerminalExecution, previewJson } from '@/lib/run-flow'
import { useAppStore } from '@/lib/store'
import { CONNECTOR_FROM, CONNECTOR_TO, CONNECTOR_FAILED, CONNECTOR_TRUE, CONNECTOR_FALSE, CONNECTOR_ATTACHMENT, CONNECTOR_APPROVED, CONNECTOR_REJECTED, CONNECTOR_ERROR, CONNECTOR_CORNER_RADIUS, PLANE_PATH } from '@/lib/connector-style'
import { connectorLaneOffset, longConnectorPath, roundedPolyline, wrapConnectorPath, type WrapEnds } from './flow-geometry'
import { findLoopBackEdges } from '@/lib/auto-layout'
import type { WorkflowEdge } from '@/lib/types'
import { isSubNodeType } from '@/lib/sub-nodes'
import { NEON, useCanvasStyle } from '@/lib/canvas-style'

/** Event the editor listens for: insert a new node in the middle of this connection. */
export const INSERT_ON_EDGE_EVENT = 'laylaflow:insert-on-edge'
export interface InsertOnEdgeDetail { edgeId: string }

/**
 * LaylaFlow's connection line. A smooth curve that fades from the colour of the
 * node it leaves to the colour of the node it enters, with a soft glow, a small
 * chevron into the target port and, on hover or selection, flowing dots plus
 * "insert a step" and "remove" buttons at its midpoint.
 */
export function FlowEdge({ id, source, target, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, label, selected, sourceHandleId }: EdgeProps) {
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
  const completed = runState === 'done'
  const sourceType = useStore(state => state.nodeLookup.get(source)?.type)
  const targetType = useStore(state => state.nodeLookup.get(target)?.type)
  const neon = useCanvasStyle() === 'neon'
  const from = neon ? NEON.purple : CONNECTOR_FROM
  const branchColor = sourceHandleId === 'true' ? CONNECTOR_TRUE
    : sourceHandleId === 'false' ? CONNECTOR_FALSE
    : sourceHandleId === 'approved' ? CONNECTOR_APPROVED
    : sourceHandleId === 'rejected' ? CONNECTOR_REJECTED
    : sourceHandleId === 'error' ? CONNECTOR_ERROR
    : null
  // Branch identity is visible even when the workflow author has not supplied a custom edge label.
  const branchLabel = sourceHandleId === 'true' ? 'True'
    : sourceHandleId === 'false' ? 'False'
    : sourceHandleId === 'approved' ? 'Approved'
    : sourceHandleId === 'rejected' ? 'Rejected'
    : sourceHandleId === 'error' ? 'Error'
    : null
  const neonBranch = sourceHandleId === 'true' || sourceHandleId === 'approved' ? NEON.emerald
    : sourceHandleId === 'false' || sourceHandleId === 'rejected' ? NEON.rose
    : sourceHandleId === 'error' ? NEON.amber
    : null
  // The failure route is a first-class path: an error edge never thins out, so the
  // fallback a workflow falls back to reads as loudly as the happy path.
  const to = neon ? (neonBranch || NEON.cyan) : (branchColor || CONNECTOR_TO)
  const canvasNodes = useStore(state => state.nodes)
  const laneOffset = connectorLaneOffset(sourceX, sourceY, targetX, targetY, canvasNodes, [source, target])
  const isErrorEdge = sourceHandleId === 'error'
  // A connection that spans more than one gap runs along its own clear lane and turns only just after its source
  // and just before its target, so it never cuts across the steps in between.
  const long = longConnectorPath(sourceX, sourceY, targetX, targetY, canvasNodes, [source, target], neon ? null : CONNECTOR_CORNER_RADIUS)
  // A connection that closes a loop (a rejection sent back for revision, a retry) is not drawn as a line at all:
  // its step shows a "back to" badge instead, so no line ever has to cross the flow.
  const canvasEdges = useStore(state => state.edges)
  const loopBack = loopEdgesOf(canvasNodes, canvasEdges).has(id)
  // The connection that carries a wrapped workflow on to its next row runs down the side and along the gap between
  // the rows, in its own lane when several make the same jump.
  const wrap = !loopBack && targetX < sourceX - 10
    ? wrapConnectorPath({ id, sourceX, sourceY, targetX, targetY }, jumpsOf(canvasNodes, canvasEdges).jumps, canvasNodes, CONNECTOR_CORNER_RADIUS, jumpsOf(canvasNodes, canvasEdges).spans)
    : null
  const targetLabel = useStore(state => String((state.nodeLookup.get(target)?.data as { label?: unknown } | undefined)?.label || target))
  // Bottom edge of the step a loop leaves from: its badge hangs just under the card, clear of the next step.
  const sourceBottom = useStore(state => { const node = state.nodeLookup.get(source); return node ? node.internals.positionAbsolute.y + (node.measured.height ?? 0) : null })
  const [path, labelX, labelY] = wrap ?? long
    ?? (neon
      ? getBezierPath({ sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition, curvature: 0.4 })
      : getSmoothStepPath({ sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition, borderRadius: CONNECTOR_CORNER_RADIUS, offset: laneOffset }))
  const gradientId = `flow-edge-${id}`
  const active = hovered || selected
  const failedColor = neon ? NEON.rose : CONNECTOR_FAILED
  const doneColor = neon ? NEON.cyan : CONNECTOR_TO
  const lineStroke = failed ? failedColor : neon ? `url(#${gradientId})` : completed ? CONNECTOR_TO : branchColor || `url(#${gradientId})`

  if (loopBack) {
    // A short line in the branch colour leaves the port, steps out and turns down into the badge under the card, so
    // it is plain which port the "back to" belongs to.
    const badgeY = Math.max(sourceY, sourceBottom ?? sourceY) + LOOP_BADGE_DROP
    const stubX = sourceX + LOOP_STUB_OUT
    const stub = roundedPolyline([[sourceX, sourceY], [stubX, sourceY], [stubX, badgeY], [sourceX + LOOP_BADGE_INSET, badgeY]], 8)
    const stubColor = neon ? (neonBranch || NEON.rose) : (branchColor || CONNECTOR_REJECTED)
    return (
      <g data-testid="edge-loop-stub" data-edge-id={id}>
        <BaseEdge id={id} path={stub} interactionWidth={16} style={{ stroke: stubColor, strokeWidth: selected ? 2 : 1.5, strokeLinecap: 'round' }} />
        <LoopBackBadge id={id} target={target} targetLabel={targetLabel} x={sourceX + LOOP_BADGE_INSET} y={badgeY} branchLabel={branchLabel} neon={neon} selected={!!selected} />
      </g>
    )
  }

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
      <defs>
        <linearGradient id={gradientId} gradientUnits="userSpaceOnUse" x1={sourceX} y1={sourceY} x2={targetX} y2={targetY}>
          <stop offset="0%" stopColor={from} />
          <stop offset="100%" stopColor={to} />
        </linearGradient>
        {neon && <filter id={`${gradientId}-blur`} x="-30%" y="-80%" width="160%" height="260%"><feGaussianBlur stdDeviation="5" /></filter>}
      </defs>
      {neon ? (
        <>
          {/* Wide blurred aura under a crisp gradient core, so the line glows without losing its shape. */}
          <path d={path} fill="none" stroke={lineStroke} strokeWidth={flowing ? 11 : active ? 10 : 8} strokeOpacity={skipped ? 0.1 : flowing ? 0.55 : active ? 0.5 : 0.36} strokeLinecap="round" filter={`url(#${gradientId}-blur)`} data-testid="edge-aura" />
          <BaseEdge id={id} path={path} interactionWidth={24} style={{ stroke: lineStroke, strokeWidth: active || flowing ? 2.5 : 2, strokeLinecap: 'round', ...(skipped ? { opacity: 0.35, strokeDasharray: '4 4' } : {}) }} />
          {/* Sleek arrowhead into the target port. */}
          <path d="M-9 -5 L2 0 L-9 5 Z" transform={`translate(${targetX - 3} ${targetY})`} fill={failed ? failedColor : to} style={{ filter: `drop-shadow(0 0 4px ${failed ? failedColor : to})` }} data-testid="edge-plane" />
          {!skipped && (
            <g className="motion-reduce:hidden" data-testid="edge-pulses">
              <circle r={flowing ? 3 : 2.2} fill="#ffffff" style={{ filter: `drop-shadow(0 0 4px ${to})` }} opacity={flowing ? 1 : 0.85}><animateMotion dur={flowing ? '1.2s' : '3.4s'} repeatCount="indefinite" path={path} /></circle>
              <circle r={flowing ? 2.4 : 1.6} fill={from} style={{ filter: `drop-shadow(0 0 4px ${from})` }} opacity={flowing ? 0.95 : 0.7}><animateMotion dur={flowing ? '1.2s' : '3.4s'} begin={flowing ? '0.4s' : '1.7s'} repeatCount="indefinite" path={path} /></circle>
            </g>
          )}
          {/* Midpoint badge: a small glowing node. It steps aside when a label or the edit toolbar sits there. */}
          {!active && !label && !branchLabel && (
            <circle cx={labelX} cy={labelY} r={4} fill="#0d111c" stroke={failed ? failedColor : completed ? doneColor : `url(#${gradientId})`} strokeWidth={1.75} style={{ filter: `drop-shadow(0 0 4px ${failed ? failedColor : to})` }} data-testid="edge-midpoint-badge" />
          )}
        </>
      ) : (
        <>
      {(active || flowing || completed) && <path d={path} fill="none" stroke={lineStroke} strokeWidth={flowing ? 7 : completed ? 4 : 5} strokeOpacity={flowing ? 0.22 : completed ? 0.12 : 0.14} strokeLinecap="round" />}
      <BaseEdge id={id} path={path} interactionWidth={24} style={{ stroke: lineStroke, strokeWidth: isErrorEdge ? 2 : active || flowing ? 2 : completed ? 2 : 1.5, strokeLinecap: 'round', ...(skipped ? { opacity: 0.35, strokeDasharray: '4 4' } : {}) }} />
      <path d={PLANE_PATH} transform={`translate(${targetX - 9} ${targetY})`} fill={failed ? CONNECTOR_FAILED : completed ? CONNECTOR_TO : to} data-testid="edge-plane" />
      {flowing && (
        <>
          <path d={PLANE_PATH} fill={to} data-testid="edge-flow-dot"><animateMotion dur="1.1s" repeatCount="indefinite" path={path} rotate="auto" /></path>
          <path d={PLANE_PATH} fill={from}><animateMotion dur="1.1s" begin="0.37s" repeatCount="indefinite" path={path} rotate="auto" /></path>
          <path d={PLANE_PATH} fill={to}><animateMotion dur="1.1s" begin="0.74s" repeatCount="indefinite" path={path} rotate="auto" /></path>
        </>
      )}
      {active && !flowing && (
        <>
          <path d={PLANE_PATH} transform="scale(0.7)" fill={to}><animateMotion dur="1.8s" repeatCount="indefinite" path={path} rotate="auto" /></path>
        </>
      )}
        </>
      )}
      <EdgeLabelRenderer>
        {(runState === 'done' || runState === 'failed' || flowing) && !active && (
          <button
            type="button"
            data-testid="edge-data"
            aria-label="Inspect the data on this connection"
            onClick={event => { event.stopPropagation(); setInspecting(open => !open) }}
            className={`nodrag nopan absolute flex h-5 w-5 items-center justify-center rounded-full border shadow-sm ${neon ? (failed ? 'border-rose-400/60 bg-slate-900/90 text-rose-300' : 'border-emerald-400/60 bg-slate-900/90 text-emerald-300') : `bg-white ${failed ? 'border-rose-300 text-rose-600' : 'border-emerald-300 text-emerald-600'}`}`}
            style={{ transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)`, pointerEvents: 'all' }}
          ><Braces className="h-3 w-3" /></button>
        )}
        {inspecting && !payload && (
          <div
            data-testid="edge-connection-inspector"
            className="nodrag nopan nowheel absolute z-30 w-64 max-w-[80vw] rounded-lg border border-slate-200 bg-white p-3 text-[11px] shadow-xl"
            style={{ transform: `translate(-50%, 0) translate(${labelX}px, ${labelY + 14}px)`, pointerEvents: 'all' }}
            onClick={event => event.stopPropagation()}
          >
            <div className="mb-2 flex items-center justify-between gap-2">
              <span className="font-semibold text-slate-800">Connection details</span>
              <button type="button" aria-label="Close connection details" className="text-slate-400 hover:text-slate-700" onClick={() => setInspecting(false)}><X className="h-3 w-3" /></button>
            </div>
            <dl className="grid grid-cols-[64px_1fr] gap-x-2 gap-y-1 text-slate-500">
              <dt>From</dt><dd className="truncate font-medium text-slate-700">{source} <span className="font-normal text-slate-400">({sourceType || 'step'})</span></dd>
              <dt>To</dt><dd className="truncate font-medium text-slate-700">{target} <span className="font-normal text-slate-400">({targetType || 'step'})</span></dd>
              <dt>Route</dt><dd className="font-medium text-slate-700">{branchLabel || (label ? String(label) : 'Default')}</dd>
              <dt>Execution</dt><dd className="font-medium capitalize text-slate-700">{runState}</dd>
            </dl>
          </div>
        )}
        {inspecting && payload && (
          <div
            data-testid="edge-payload"
            className="nodrag nopan nowheel absolute z-30 w-72 max-w-[80vw] rounded-lg border border-slate-200 bg-white p-2 text-[11px] shadow-xl"
            style={{ transform: `translate(-50%, 0) translate(${labelX}px, ${labelY + 14}px)`, pointerEvents: 'all' }}
            onClick={event => event.stopPropagation()}
          >
            <div className="mb-1 flex items-center justify-between gap-2">
              <span className="font-medium text-slate-700">
                Data on this connection
                <span className="ml-1 font-normal text-slate-400">{payload.sourceStatus}{payload.sourceDurationMs != null ? ` · ${payload.sourceDurationMs} ms` : ''}</span>
              </span>
              <span className="flex items-center gap-1">
                <button type="button" aria-label="Copy payload" className="text-slate-400 hover:text-slate-700"
                  onClick={() => { void navigator.clipboard?.writeText(previewJson(payload.output, 1_000_000).text).then(() => toast.success('Payload copied'), () => toast.error('Could not copy')) }}
                ><Copy className="h-3 w-3" /></button>
                <button type="button" aria-label="Close" className="text-slate-400 hover:text-slate-700" onClick={() => setInspecting(false)}><X className="h-3 w-3" /></button>
              </span>
            </div>
            {payload.error && <p className="mb-1 rounded bg-rose-50 p-1 text-rose-700">{payload.error}</p>}
            {(() => {
              const preview = previewJson(payload.output)
              return (
                <>
                  <pre className="max-h-48 overflow-auto rounded bg-slate-50 p-1.5 font-mono text-[10px] text-slate-700">{preview.text}</pre>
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
            className={`nodrag nopan pointer-events-none absolute rounded-full border px-2 py-0.5 text-[10px] font-semibold shadow-sm ${neon ? (branchLabel === 'True' ? 'border-emerald-400/50 bg-slate-900/90 text-emerald-300' : branchLabel === 'False' ? 'border-rose-400/50 bg-slate-900/90 text-rose-300' : 'border-slate-600/60 bg-slate-900/90 font-medium text-slate-300') : branchLabel === 'True' ? 'border-teal-200 bg-teal-50 text-teal-800' : branchLabel === 'False' ? 'border-rose-200 bg-rose-50 text-rose-800' : 'border-slate-200 bg-white font-medium text-slate-600'}`}
            style={{ transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)` }}
          >
            {branchLabel || String(label)}
            {branchLabel && label ? <span className="ml-1 font-normal opacity-75">{String(label)}</span> : null}
          </div>
        )}
        {active && (
          <div
            className={`nodrag nopan absolute flex items-center gap-1 rounded-full border p-0.5 shadow-md ${neon ? 'border-cyan-400/40 bg-slate-900/90 shadow-[0_0_12px_rgba(56,189,248,0.3)]' : 'border-slate-200 bg-white'}`}
            style={{ transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)`, pointerEvents: 'all' }}
            onMouseEnter={() => setHovered(true)}
            onMouseLeave={() => setHovered(false)}
          >
            {(branchLabel || label) && <span className={`px-1.5 text-[10px] font-semibold ${neon ? 'text-slate-200' : 'text-slate-700'}`}>{branchLabel || String(label)}{branchLabel && label ? ` · ${String(label)}` : ''}</span>}
            <button
              type="button"
              data-testid="edge-insert"
              aria-label="Insert a step here"
              title="Insert a step here"
              onClick={event => { event.stopPropagation(); window.dispatchEvent(new CustomEvent<InsertOnEdgeDetail>(INSERT_ON_EDGE_EVENT, { detail: { edgeId: id } })) }}
              className={`flex h-5 w-5 items-center justify-center rounded-full transition-colors hover:bg-emerald-500 hover:text-white ${neon ? 'text-cyan-300' : 'text-slate-500'}`}
            ><Plus className="h-3 w-3" /></button>
            <button
              type="button"
              data-testid="edge-remove"
              aria-label="Remove this connection"
              title="Remove this connection"
              onClick={event => { event.stopPropagation(); useAppStore.getState().removeEdge(id) }}
              className={`flex h-5 w-5 items-center justify-center rounded-full transition-colors hover:bg-rose-500 hover:text-white ${neon ? 'text-slate-300' : 'text-slate-500'}`}
            ><X className="h-3 w-3" /></button>
          </div>
        )}
      </EdgeLabelRenderer>
    </g>
  )
}

/**
 * A loop-back connection, shown as a badge hanging under the step it leaves from (reached by a short line from its
 * port) instead of a line back across the canvas:
 * "↺ back to <step>". Clicking it brings that step into view and selects it; the × removes the connection.
 */
function LoopBackBadge({ id, target, targetLabel, x, y, branchLabel, neon, selected }: { id: string; target: string; targetLabel: string; x: number; y: number; branchLabel: string | null; neon: boolean; selected: boolean }) {
  const { fitView, setNodes } = useReactFlow()
  const [hovered, setHovered] = useState(false)
  const reveal = () => {
    setNodes(nodes => nodes.map(node => (node.selected === (node.id === target) ? node : { ...node, selected: node.id === target })))
    void fitView({ nodes: [{ id: target }], padding: 0.6, maxZoom: 1.1, duration: 400 })
  }
  return (
    <EdgeLabelRenderer>
      <div
        data-testid="edge-loop-badge"
        data-edge-id={id}
        className={`nodrag nopan absolute flex max-w-[190px] items-center gap-1 rounded-full border py-0.5 pl-2 pr-1 text-[10px] font-semibold shadow-sm ${neon ? 'border-rose-400/50 bg-slate-900/90 text-rose-300' : 'border-rose-200 bg-rose-50 text-rose-700'} ${selected ? 'ring-2 ring-rose-400/60' : ''}`}
        style={{ transform: `translate(-100%, -50%) translate(${x}px, ${y}px)`, pointerEvents: 'all' }}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
      >
        <button
          type="button"
          className="flex min-w-0 items-center gap-1"
          aria-label={`${branchLabel ? `${branchLabel}: ` : ''}goes back to ${targetLabel}. Show that step`}
          title={`${branchLabel ? `${branchLabel}: ` : ''}goes back to ${targetLabel}`}
          onClick={event => { event.stopPropagation(); reveal() }}
        >
          <RotateCcw className="h-3 w-3 shrink-0" />
          <span className="truncate">back to {targetLabel}</span>
        </button>
        <button
          type="button"
          data-testid="edge-remove"
          aria-label="Remove this connection"
          title="Remove this connection"
          onClick={event => { event.stopPropagation(); useAppStore.getState().removeEdge(id) }}
          className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-full transition-opacity hover:bg-rose-500 hover:text-white ${hovered || selected ? 'opacity-100' : 'opacity-0'}`}
        ><X className="h-2.5 w-2.5" /></button>
      </div>
    </EdgeLabelRenderer>
  )
}

/** A loop's short line: how far it steps out of the port, how far under the card the badge sits, and where the badge
 * ends relative to the port (the line enters the badge's right-hand end). */
const LOOP_STUB_OUT = 18
const LOOP_BADGE_DROP = 20
const LOOP_BADGE_INSET = 4

/** The loop-closing connections of the canvas, worked out once per change to its steps or connections. */
const loopCache = new WeakMap<object, { nodes: unknown; loops: Set<string> }>()
function loopEdgesOf(nodes: readonly { id: string }[], edges: readonly { id: string; source: string; target: string; sourceHandle?: string | null }[]): Set<string> {
  const hit = loopCache.get(edges)
  if (hit && hit.nodes === nodes) return hit.loops
  const loops = findLoopBackEdges(nodes.map(node => node.id), edges as WorkflowEdge[])
  loopCache.set(edges, { nodes, loops })
  return loops
}

/**
 * Rough ends of every forward connection that points back to the left (a jump to the next row), and the vertical
 * extent of every other connection, from the cards' positions: enough to find the gap between rows and give each
 * jump its own lane. Worked out once per change to the canvas.
 */
type CanvasCard = { id: string; type?: string; position: { x: number; y: number }; measured?: { width?: number; height?: number } }
interface Jumps { jumps: WrapEnds[]; spans: Array<{ top: number; bottom: number }> }
const jumpCache = new WeakMap<object, { edges: unknown; result: Jumps }>()
function jumpsOf(nodes: readonly CanvasCard[], edges: readonly { id: string; source: string; target: string; sourceHandle?: string | null }[]): Jumps {
  const hit = jumpCache.get(nodes)
  if (hit && hit.edges === edges) return hit.result
  const loops = loopEdgesOf(nodes, edges)
  const byId = new Map(nodes.map(node => [node.id, node]))
  const result: Jumps = { jumps: [], spans: [] }
  const middle = (node: CanvasCard) => node.position.y + (node.measured?.height ?? 0) / 2
  for (const edge of edges) {
    const from = byId.get(edge.source), to = byId.get(edge.target)
    if (!from || !to || loops.has(edge.id)) continue
    const sourceX = from.position.x + (from.measured?.width ?? 0), targetX = to.position.x
    const plugIn = isSubNodeType(from.type ?? '') || isSubNodeType(to.type ?? '')
    if (!plugIn && targetX < sourceX - 10) result.jumps.push({ id: edge.id, sourceX, sourceY: middle(from), targetX, targetY: middle(to) })
    else result.spans.push({ top: Math.min(middle(from), middle(to)), bottom: Math.max(middle(from), middle(to)) })
  }
  jumpCache.set(nodes, { edges, result })
  return result
}

/**
 * A plug-in connection between a sub-node and the step it belongs to: dashed, with no insert button, because it is
 * not part of the step flow and nothing can be inserted into it.
 */
export function AttachEdge({ id, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, selected }: EdgeProps) {
  // Attachment links are intentionally curved and violet: they describe AI/tool resources,
  // not the ordered execution path represented by Flight Path connectors.
  const [path] = getBezierPath({ sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition, curvature: 0.3 })
  const color = selected ? CONNECTOR_TO : CONNECTOR_ATTACHMENT
  return (
    <g data-testid="attach-edge" data-selected={selected ? 'true' : 'false'}>
      {selected && <path d={path} fill="none" stroke={color} strokeWidth={6} strokeOpacity={0.14} strokeLinecap="round" />}
      <BaseEdge id={id} path={path} interactionWidth={22} style={{ stroke: color, strokeWidth: selected ? 2.25 : 1.6, strokeDasharray: '5 4', strokeLinecap: 'round' }} />
      <circle cx={sourceX} cy={sourceY} r={selected ? 3.5 : 2.75} fill={color} stroke="white" strokeWidth={1.25} />
      <circle cx={targetX} cy={targetY} r={selected ? 4 : 3.25} fill="white" stroke={color} strokeWidth={1.5} />
    </g>
  )
}

export const flowEdgeTypes = { flow: FlowEdge, attach: AttachEdge }
