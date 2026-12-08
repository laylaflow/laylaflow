'use client'

/**
 * Edge Inspector — click any connection to see what actually travels along it.
 *
 * One panel that joins the two halves of edge inspection that previously
 * lived apart: the derived schema (what fields the upstream step emits on
 * this port, from edge-schema) and the live/last-run payload (what the run
 * actually produced, from the recorded node executions), plus the resolved
 * item count and the upstream step's duration.
 *
 * Opened by clicking an edge (onEdgeClick in canvas-editor) or pressing
 * Enter/Space on a focused connection; closed with Escape or the close
 * button. Purely client-side: reads the zustand store, no fetching.
 */

import { useEffect, useMemo } from 'react'
import { Braces, Copy, Hash, Timer, X } from 'lucide-react'
import { toast } from 'sonner'
import { useAppStore } from '@/lib/store'
import { deriveEdgeSchema } from '@/lib/edge-schema'
import { edgePayload, previewJson } from '@/lib/run-flow'

/** Count the items a payload would feed a downstream list-consumer. */
function itemCount(output: Record<string, unknown> | undefined): number | null {
  if (!output || typeof output !== 'object') return null
  for (const key of ['records', 'items', 'results']) {
    const value = output[key]
    if (Array.isArray(value)) return value.length
  }
  return null
}

export function EdgeInspectorPanel() {
  const selectedEdgeId = useAppStore(state => state.selectedEdgeId)
  const setSelectedEdge = useAppStore(state => state.setSelectedEdge)
  const definition = useAppStore(state => state.workflowDefinition)
  const runEntries = useAppStore(state => (state.selectedExecutionId ? state.nodeExecutions[state.selectedExecutionId] : undefined))

  useEffect(() => {
    if (!selectedEdgeId) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setSelectedEdge(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [selectedEdgeId, setSelectedEdge])

  const edge = useMemo(
    () => (selectedEdgeId ? definition.edges.find(candidate => candidate.id === selectedEdgeId) ?? null : null),
    [selectedEdgeId, definition],
  )

  const schema = useMemo(
    () => (edge ? deriveEdgeSchema({ source: edge.source, sourceHandle: edge.sourceHandle }, definition) : null),
    [edge, definition],
  )

  const payload = useMemo(
    () => (edge ? edgePayload(runEntries, edge.source, edge.target) : null),
    [edge, runEntries],
  )

  const sourceNode = useMemo(
    () => (edge ? definition.nodes.find(node => node.id === edge.source) ?? null : null),
    [edge, definition],
  )
  const targetNode = useMemo(
    () => (edge ? definition.nodes.find(node => node.id === edge.target) ?? null : null),
    [edge, definition],
  )
  const sourceLabel = String(sourceNode?.data?.label ?? sourceNode?.id ?? '')
  const targetLabel = String(targetNode?.data?.label ?? targetNode?.id ?? '')
  const handleLabel = edge?.sourceHandle ? String(edge.sourceHandle) : 'default'
  const items = itemCount(payload?.output)
  const json = payload ? previewJson(payload.output, 6000) : null

  if (!selectedEdgeId || !edge) return null

  return (
    <aside
      data-testid="edge-inspector"
      aria-label={`Inspector for the connection from ${sourceLabel} to ${targetLabel}`}
      className="absolute right-4 top-16 z-40 w-80 max-w-[calc(100vw-2rem)] rounded-xl border border-slate-200 bg-white shadow-xl"
    >
      <div className="flex items-start justify-between gap-2 border-b border-slate-100 px-3 py-2">
        <div className="min-w-0">
          <p className="truncate text-xs font-semibold text-slate-800">{sourceLabel} → {targetLabel}</p>
          <p className="text-[10px] font-medium uppercase tracking-wide text-slate-400">{handleLabel} port</p>
        </div>
        <button
          type="button"
          data-testid="edge-inspector-close"
          aria-label="Close edge inspector"
          className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
          onClick={() => setSelectedEdge(null)}
        ><X className="h-3.5 w-3.5" /></button>
      </div>

      <div className="space-y-3 px-3 py-2 text-[11px]">
        <div className="flex items-center gap-3 text-slate-600">
          <span className="inline-flex items-center gap-1" data-testid="edge-inspector-duration">
            <Timer className="h-3 w-3 text-slate-400" />
            {payload?.sourceDurationMs != null ? `${payload.sourceDurationMs} ms` : 'no run yet'}
          </span>
          <span className="inline-flex items-center gap-1" data-testid="edge-inspector-items">
            <Hash className="h-3 w-3 text-slate-400" />
            {items != null ? `${items} item${items === 1 ? '' : 's'}` : '—'}
          </span>
          {payload?.error && <span className="truncate rounded bg-rose-50 px-1.5 py-0.5 text-rose-700">{payload.error}</span>}
        </div>

        <div>
          <p className="mb-1 flex items-center gap-1 font-semibold text-slate-700">
            <Braces className="h-3 w-3 text-slate-400" /> Resolved payload
          </p>
          {json ? (
            <pre className="max-h-40 overflow-auto rounded bg-slate-50 p-1.5 font-mono text-[10px] leading-snug text-slate-700">{json.text}</pre>
          ) : (
            <p className="rounded bg-slate-50 p-1.5 text-slate-500">Run the workflow (or select a run) to see the data that crossed this connection.</p>
          )}
          {json?.truncated && <p className="mt-1 text-slate-400">Truncated for display.</p>}
          {payload && (
            <button
              type="button"
              className="mt-1 inline-flex items-center gap-1 rounded border border-slate-200 px-1.5 py-0.5 text-[10px] font-medium text-slate-600 hover:bg-slate-50"
              onClick={() => { void navigator.clipboard?.writeText(previewJson(payload.output, 1_000_000).text).then(() => toast.success('Payload copied'), () => toast.error('Could not copy')) }}
            ><Copy className="h-3 w-3" /> Copy payload</button>
          )}
        </div>

        {schema && (
          <div>
            <p className="mb-1 font-semibold text-slate-700">{schema.title}</p>
            <dl className="grid grid-cols-[minmax(0,5rem)_4.5rem_1fr] gap-x-2 gap-y-0.5 rounded bg-slate-50 p-1.5">
              <dt className="font-medium text-slate-500">Field</dt>
              <dt className="font-medium text-slate-500">Type</dt>
              <dt className="font-medium text-slate-500">Description</dt>
              {schema.fields.map(field => (
                <div key={field.name} className="col-span-3 grid grid-cols-subgrid">
                  <dd className="truncate font-mono text-[10px] text-slate-700">{field.name}</dd>
                  <dd className="text-[10px] text-slate-500">{field.type}</dd>
                  <dd className="truncate text-[10px] text-slate-500" title={field.description}>{field.description}</dd>
                </div>
              ))}
            </dl>
          </div>
        )}
      </div>
    </aside>
  )
}
