'use client'

/**
 * Edge Schema Preview overlay — hover an edge to see its JSON schema.
 *
 * Differentiator vs n8n / Make / Zapier / Workato / Tray / ActivePieces /
 * Retool: none of those surface the data shape on the canvas. Users
 * have to run the workflow and inspect the output to find out what
 * fields exist. FlowPilot now lets users hover an edge to see the JSON
 * schema of the upstream node's output in a popover.
 *
 * Strictly additive: a sibling overlay that reads workflowDefinition
 * from the existing app store, derives the schema for each edge via
 * the pure function in src/lib/edge-schema.ts, and renders a popover
 * when the user hovers an edge. The popover shows the upstream node
 * label + type, the typed-port source type, and the field list with
 * sample values. No existing code is modified.
 *
 * Hover detection: we use React Flow's `onEdgeMouseEnter` /
 * `onEdgeMouseLeave` events (additive prop additions on <ReactFlow>;
 * no existing prop is touched). The popover is positioned at the
 * pointer position.
 *
 * Closing: the popover auto-hides on edge leave or on Escape.
 */

import { useEffect, useMemo, useState } from 'react'
import { useAppStore } from '@/lib/store'
import { deriveEdgeSchema, type EdgeSchemaPreview } from '@/lib/edge-schema'
import { Braces, X } from 'lucide-react'

/** The currently-hovered edge, with the screen position of the cursor. */
interface HoveredEdge {
  edgeId: string
  clientX: number
  clientY: number
}

export function EdgeSchemaPreviewOverlay() {
  const workflowDefinition = useAppStore(s => s.workflowDefinition)
  const [hovered, setHovered] = useState<HoveredEdge | null>(null)

  // Close on Escape.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setHovered(null) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // Derive the schema preview for the hovered edge.
  const preview = useMemo<EdgeSchemaPreview | null>(() => {
    if (!hovered) return null
    const edge = workflowDefinition.edges.find(e => e.id === hovered.edgeId)
    if (!edge) return null
    return deriveEdgeSchema(edge, workflowDefinition)
  }, [hovered, workflowDefinition])

  // Mouse enter/leave listeners on the rendered React Flow edges. We
  // attach via document delegation so we don't modify React Flow's edge
  // rendering. The .react-flow__edge elements get an `data-id` attribute
  // with the edge id, which we use to identify which edge is hovered.
  useEffect(() => {
    const container = document.querySelector('.react-flow') as HTMLElement | null
    if (!container) return

    const onMove = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null
      // Walk up to find the .react-flow__edge ancestor.
      const edgeEl = target?.closest('.react-flow__edge') as HTMLElement | null
      if (!edgeEl) {
        setHovered(null)
        return
      }
      const edgeId = edgeEl.getAttribute('data-id')
      if (!edgeId) {
        setHovered(null)
        return
      }
      setHovered({ edgeId, clientX: event.clientX, clientY: event.clientY })
    }
    const onLeave = () => setHovered(null)

    container.addEventListener('mousemove', onMove)
    container.addEventListener('mouseleave', onLeave)
    return () => {
      container.removeEventListener('mousemove', onMove)
      container.removeEventListener('mouseleave', onLeave)
    }
  }, [])

  if (!hovered || !preview) return null

  // Position the popover near the cursor, clamped inside the viewport.
  const popoverWidth = 320
  const popoverMaxHeight = 360
  const offset = 12
  let left = hovered.clientX + offset
  let top = hovered.clientY + offset
  if (left + popoverWidth > window.innerWidth - 8) {
    left = hovered.clientX - popoverWidth - offset
  }
  if (top + popoverMaxHeight > window.innerHeight - 8) {
    top = hovered.clientY - popoverMaxHeight - offset
  }
  left = Math.max(8, left)
  top = Math.max(8, top)

  return (
    <div
      data-testid="edge-schema-preview"
      className="pointer-events-none fixed z-40 rounded-lg border border-slate-200 bg-white shadow-xl flex flex-col"
      style={{ left, top, width: popoverWidth, maxHeight: popoverMaxHeight }}
    >
      {/* Header */}
      <div className="flex items-center gap-2 px-3 py-2 border-b border-slate-100">
        <Braces className="h-3.5 w-3.5 text-violet-500 shrink-0" />
        <div className="flex-1 min-w-0">
          <div className="text-xs font-semibold text-slate-800 truncate">{preview.title}</div>
          <div className="text-[10px] text-slate-500 truncate">
            {preview.sourceNodeLabel}{' '}
            <span className="font-mono text-slate-400">· {preview.sourceNodeType}</span>
            {preview.sourceHandle && (
              <span className="font-mono text-slate-400"> · {preview.sourceHandle}</span>
            )}
            {preview.sourcePortType && (
              <span className="ml-1 inline-block rounded bg-violet-50 px-1 text-[9px] text-violet-700 font-mono">
                {preview.sourcePortType}
              </span>
            )}
          </div>
        </div>
        <X className="h-3 w-3 text-slate-300 shrink-0" aria-hidden />
      </div>

      {/* Field list */}
      <div className="flex-1 overflow-y-auto p-2 space-y-1">
        {preview.fields.length === 0 ? (
          <p className="text-[10px] text-slate-400 px-1 py-2">
            No output fields known for this node type.
          </p>
        ) : (
          preview.fields.map(field => (
            <div key={field.name} className="rounded-md border border-slate-100 bg-slate-50 px-2 py-1">
              <div className="flex items-center gap-1.5">
                <span className="text-[11px] font-mono font-medium text-slate-800 truncate">
                  {field.name}
                </span>
                <span className="text-[9px] font-mono text-violet-600 bg-violet-50 rounded px-1 shrink-0">
                  {field.type}
                </span>
              </div>
              {field.description && (
                <div className="text-[10px] text-slate-500 mt-0.5">{field.description}</div>
              )}
              <div className="mt-1 rounded border border-slate-200 bg-white px-1.5 py-0.5 font-mono text-[10px] text-slate-600 overflow-x-auto whitespace-pre">
                {formatSample(field.sample)}
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  )
}

/** Compact JSON formatter for the sample value. */
function formatSample(sample: unknown): string {
  if (sample === null || sample === undefined) return 'null'
  if (typeof sample === 'string') return `"${sample}"`
  try {
    return JSON.stringify(sample, null, 0)
  } catch {
    return String(sample)
  }
}
