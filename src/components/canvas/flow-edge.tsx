'use client'

import { useMemo, useState } from 'react'
import { BaseEdge, EdgeLabelRenderer, getBezierPath, useStore, type EdgeProps } from '@xyflow/react'
import { Braces, Copy, Plus, X } from 'lucide-react'
import { toast } from 'sonner'
import { edgePayload, edgeRunState, isTerminalExecution, previewJson } from '@/lib/run-flow'
import { useAppStore } from '@/lib/store'
import { isTriggerNodeType } from '@/lib/canvas-graph'

/** Edge colour follows the step it leaves: trigger purple, AI teal, logic amber, every other step blue. */
function edgeCategoryColor(sourceType: string | undefined): string {
  if (!sourceType) return '#2563EB'
  if (isTriggerNodeType(sourceType)) return '#7C5CFF'
  if (['ai_agent', 'openai_completion', 'rag_query', 'format_social'].includes(sourceType)) return '#0D9488'
  if (['condition', 'router', 'merge', 'loop', 'iterator', 'aggregator', 'delay', 'wait', 'transform', 'code', 'javascript', 'formula', 'mapper', 'set_variable'].includes(sourceType)) return '#D97706'
  return '#2563EB'
}
import { CONNECTOR_FROM, CONNECTOR_TO, CONNECTOR_FAILED, CONNECTOR_TRUE, CONNECTOR_FALSE, CONNECTOR_ATTACHMENT, CONNECTOR_APPROVED, CONNECTOR_REJECTED, CONNECTOR_ERROR, PLANE_PATH } from '@/lib/connector-style'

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
  const from = CONNECTOR_FROM
  const branchColor = sourceHandleId === 'true' ? CONNECTOR_TRUE
    : sourceHandleId === 'false' ? CONNECTOR_FALSE
    : sourceHandleId === 'approved' ? '#16A34A'
    : sourceHandleId === 'needs_review' ? '#D97706'
    : sourceHandleId === 'rejected' ? '#DC2626'
    : sourceHandleId === 'error' ? CONNECTOR_ERROR
    : null
  // Branch identity is visible even when the workflow author has not supplied a custom edge label.
  const branchLabel = sourceHandleId === 'true' ? 'True'
    : sourceHandleId === 'false' ? 'False'
    : sourceHandleId === 'approved' ? 'Approved'
    : sourceHandleId === 'rejected' ? 'Rejected'
    : sourceHandleId === 'error' ? 'Error'
    : null
  const to = branchColor || CONNECTOR_TO
  // Smooth curves, as in the reference canvas.
  const [path, labelX, labelY] = getBezierPath({ sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition, curvature: 0.35 })
  // Triggers and merge/router steps send purple lines, every other step blue.
  const solid = edgeCategoryColor(sourceType)
  const active = hovered || selected
  const lineStroke = failed ? CONNECTOR_FAILED : completed ? CONNECTOR_TO : branchColor || solid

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
      {(active || flowing || completed) && <path d={path} fill="none" stroke={lineStroke} strokeWidth={flowing ? 7 : completed ? 4 : 5} strokeOpacity={flowing ? 0.22 : completed ? 0.12 : 0.14} strokeLinecap="round" />}
      <BaseEdge id={id} path={path} interactionWidth={24} style={{ stroke: lineStroke, strokeWidth: active || flowing ? 2 : 1.5, strokeLinecap: 'round', ...(skipped ? { opacity: 0.35, strokeDasharray: '4 4' } : {}) }} />
      <path d="M0 0 L-8 -4 L-8 4 Z" transform={`translate(${targetX} ${targetY})`} fill={failed ? CONNECTOR_FAILED : completed ? CONNECTOR_TO : to} data-testid="edge-plane" />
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
            className={`nodrag nopan pointer-events-none absolute rounded-full border px-2 py-0.5 text-[10px] font-semibold shadow-sm ${branchLabel === 'True' || branchLabel === 'Approved' ? 'border-emerald-200 bg-emerald-50 text-emerald-700' : branchLabel === 'False' || branchLabel === 'Rejected' ? 'border-rose-200 bg-rose-50 text-rose-700' : branchLabel === 'Error' ? 'border-amber-200 bg-amber-50 text-amber-700' : 'border-slate-200 bg-white text-slate-700'}`}
            style={{ transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)` }}
          >
            {branchLabel || String(label)}
            {branchLabel && label ? <span className="ml-1 font-normal opacity-75">{String(label)}</span> : null}
          </div>
        )}
        {active && (
          <div
            className="nodrag nopan absolute flex items-center gap-1 rounded-full border border-slate-200 bg-white p-0.5 shadow-lg"
            style={{ transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)`, pointerEvents: 'all' }}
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
