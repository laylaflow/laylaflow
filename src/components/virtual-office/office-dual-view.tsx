'use client'

/**
 * Office Dual-View Engine (blueprint pillar #1).
 *
 * One unified workflow graph, rendered in two synchronized views:
 *
 *   - Office View  (Executive / Business mode): the workflow laid out as the
 *     living office floor — triggers in the mailroom, AI employees at their
 *     desks, approvals at Your Desk — with live status badges from the latest
 *     run (Working / Waiting at Your Desk / Completed / Failed).
 *   - Canvas View  (Builder / Technical mode): the exact underlying nodes
 *     (webhook, HTTP, RSS, router, sub-agents) wired together, read-only,
 *     with the same live status colors. Editing happens in the Studio.
 *
 * Clicking a station in either view opens the 3-tab Desk Inspector for the
 * latest run's step.
 */

import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Background, BackgroundVariant, Controls,
  ReactFlow, type Edge, type Node, type NodeProps,
} from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import { Building2, ExternalLink, LayoutDashboard, Loader2, Workflow } from 'lucide-react'
import { api } from '@/lib/api-client'
import { OfficeDeskInspector } from './office-desk-inspector'
import type { OfficeWorkflowSummary } from './office-workflow-studio'

type DefinitionNode = { id: string; type: string; label: string; config: Record<string, unknown>; position?: { x: number; y: number } }
type DefinitionEdge = { id: string; source: string; target: string; sourcePort?: string }

type RunStep = {
  nodeId: string; nodeType: string; status: string
  input?: unknown; output?: unknown
  errorCode?: string | null; errorMessage?: string | null
  startedAt?: string | null; finishedAt?: string | null
}

type RunSummary = { id: string; status: string; triggerType?: string; createdAt?: string }

const ROOMS: Array<{ id: string; name: string; hint: string; types: string[] }> = [
  { id: 'triggers', name: 'Mailroom & Triggers', hint: 'How work enters the office', types: ['manual_trigger', 'schedule_trigger', 'webhook_trigger', 'event_trigger', 'rss_trigger'] },
  { id: 'agents', name: 'AI Employees', hint: 'Lead agents and specialists at their desks', types: ['ai_agent', 'ai_assistant', 'classifier'] },
  { id: 'reviews', name: 'Your Desk — Reviews', hint: 'Humans hold the final stamp', types: ['approval', 'assignment'] },
  { id: 'ops', name: 'Integrations & Data', hint: 'HTTP, apps, logic and stores', types: ['http_request', 'app_action', 'email', 'condition', 'decision', 'switch', 'loop', 'filter', 'transform', 'store', 'retrieve'] },
  { id: 'dispatch', name: 'Reports & Dispatch', hint: 'Results leave the office here', types: ['notification', 'output', 'report', 'external_api_response'] },
]

function roomFor(type: string): string {
  return ROOMS.find(room => room.types.includes(type))?.id || 'ops'
}

const STATUS_LABEL: Record<string, string> = {
  succeeded: 'Completed',
  running: 'Working…',
  waiting_approval: 'Waiting at Your Desk',
  failed: 'Failed',
  skipped: 'Not reached',
}

const STATUS_CHIP: Record<string, string> = {
  succeeded: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300',
  running: 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300',
  waiting_approval: 'bg-purple-100 text-purple-800 dark:bg-purple-950 dark:text-purple-300',
  failed: 'bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300',
  skipped: 'bg-gray-100 text-gray-600 dark:bg-gray-800 dark:text-gray-300',
}

const STATUS_DOT: Record<string, string> = {
  succeeded: 'bg-emerald-500',
  running: 'bg-amber-500 animate-pulse',
  waiting_approval: 'bg-purple-500 animate-pulse',
  failed: 'bg-red-500',
  skipped: 'bg-gray-300',
}

/** Read-only canvas node: type chip + label + live status. */
function DualViewNode({ data }: NodeProps) {
  const payload = (data || {}) as { label?: string; nodeType?: string; status?: string }
  const status = payload.status || 'idle'
  return (
    <div className="min-w-44 max-w-56 rounded-lg border bg-background px-3 py-2 shadow-sm">
      <div className="flex items-center gap-2">
        <span className={`h-2 w-2 shrink-0 rounded-full ${STATUS_DOT[status] || 'bg-slate-300'}`} />
        <span className="truncate text-xs font-semibold">{payload.label}</span>
      </div>
      <p className="mt-1 truncate text-[10px] text-slate-500">{payload.nodeType?.replace(/_/g, ' ')} · {STATUS_LABEL[status] || 'Idle'}</p>
    </div>
  )
}

const dualNodeTypes = { dual: DualViewNode }

export function OfficeDualViewArea({
  workflows,
  initialWorkflowId,
  onOpenStudio,
}: {
  workflows: OfficeWorkflowSummary[]
  initialWorkflowId: string | null
  onOpenStudio?: (workflowId: string) => void
}) {
  const [workflowId, setWorkflowId] = useState<string | null>(initialWorkflowId || workflows[0]?.id || null)
  const [view, setView] = useState<'office' | 'canvas'>('office')
  const [selectedRun, setSelectedRun] = useState<RunSummary | null>(null)
  const [steps, setSteps] = useState<RunStep[]>([])
  const [runLoading, setRunLoading] = useState(false)
  const [runError, setRunError] = useState<string | null>(null)
  const [inspectorOpen, setInspectorOpen] = useState(false)

  const workflow = workflows.find(entry => entry.id === workflowId) || null
  const definition = workflow?.definition as { nodes?: DefinitionNode[]; edges?: DefinitionEdge[] } | undefined
  const nodes = useMemo(() => definition?.nodes || [], [definition])
  const edges = useMemo(() => definition?.edges || [], [definition])

  // Latest run for the selected workflow + its step statuses.
  const loadRun = useCallback(async (targetWorkflowId: string) => {
    setRunLoading(true)
    setRunError(null)
    try {
      const listResult = await api.get<{ items: RunSummary[] }>(`/api/v1/virtual-office/runs?workflowId=${encodeURIComponent(targetWorkflowId)}&limit=1`)
      if (!listResult.success || !listResult.data) throw new Error(listResult.success ? 'Empty runs response' : listResult.error)
      const latest = listResult.data.items?.[0] || null
      setSelectedRun(latest)
      if (!latest) {
        setSteps([])
        return
      }
      const detail = await api.get<{ run: RunSummary; steps: RunStep[] }>(`/api/v1/virtual-office/runs/${encodeURIComponent(latest.id)}`)
      if (!detail.success || !detail.data) throw new Error(detail.success ? 'Empty run response' : detail.error)
      const detailData = detail.data
      setSelectedRun(previous => previous?.id === detailData.run.id ? { ...previous, ...detailData.run } : detailData.run)
      setSteps(detailData.steps || [])
    } catch {
      setRunError('Could not load the latest run for this workflow.')
    } finally {
      setRunLoading(false)
    }
  }, [])

  useEffect(() => {
    if (!workflowId) return
    void loadRun(workflowId)
  }, [workflowId, loadRun])

  // Poll while the run is in flight.
  useEffect(() => {
    if (!workflowId || !selectedRun) return
    if (!['queued', 'running', 'waiting_approval'].includes(selectedRun.status)) return
    const timer = setInterval(() => { void loadRun(workflowId) }, 5000)
    return () => clearInterval(timer)
  }, [workflowId, selectedRun?.status, loadRun])

  const statusByNode = useMemo(() => {
    const map = new Map<string, RunStep>()
    for (const step of steps) map.set(step.nodeId, step)
    return map
  }, [steps])

  const roomGroups = useMemo(() => {
    return ROOMS.map(room => ({
      ...room,
      items: nodes.filter(node => room.types.includes(node.type)),
    })).filter(room => room.items.length > 0)
  }, [nodes])

  // Canvas view: read-only ReactFlow with the same statuses.
  const flowNodes = useMemo<Node[]>(() => {
    const columnByRoom = new Map<string, number>()
    return nodes.map(node => {
      const room = roomFor(node.type)
      const column = columnByRoom.get(room) ?? 0
      columnByRoom.set(room, column + 1)
      const step = statusByNode.get(node.id)
      const status = step?.status || 'idle'
      return {
        id: node.id,
        type: 'dual',
        position: node.position ? { x: node.position.x, y: node.position.y } : { x: column * 240, y: ROOMS.findIndex(entry => entry.id === room) * 160 },
        data: {
          label: node.label,
          nodeType: node.type,
          status,
        },
        draggable: false,
        selectable: true,
      }
    })
  }, [nodes, statusByNode])

  const flowEdges = useMemo<Edge[]>(() => edges.map(edge => ({
    id: edge.id,
    source: edge.source,
    target: edge.target,
    animated: statusByNode.get(edge.source)?.status === 'running',
    style: {
      stroke: statusByNode.get(edge.source)?.status === 'succeeded' ? '#10b981' : '#94a3b8',
      strokeWidth: 2,
    },
  })), [edges, statusByNode])

  const openInspector = () => {
    if (selectedRun) setInspectorOpen(true)
  }

  if (workflows.length === 0) {
    return (
      <div className="rounded-xl border border-dashed p-8 text-center">
        <Workflow className="mx-auto h-8 w-8 text-slate-300" />
        <p className="mt-2 text-sm font-medium">No office workflows yet</p>
        <p className="mt-1 text-xs text-slate-500">Create one in the Studio, then watch it run here — office view and node view share one graph.</p>
        {onOpenStudio && (
          <button type="button" onClick={() => onOpenStudio('')} className="mt-3 rounded-md bg-violet-500 px-3 py-1.5 text-xs font-medium text-white">Open Studio</button>
        )}
      </div>
    )
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex items-center gap-2">
          <Building2 className="h-4 w-4 text-violet-500" />
          <h2 className="text-sm font-semibold">Dual-View Engine</h2>
        </div>
        <select
          value={workflowId || ''}
          onChange={event => { setWorkflowId(event.target.value || null); setInspectorOpen(false) }}
          className="max-w-64 rounded-md border bg-background px-2 py-1.5 text-xs"
          aria-label="Choose a workflow to watch"
        >
          {workflows.map(entry => (
            <option key={entry.id} value={entry.id}>{entry.name}{entry.status === 'active' ? ' (live)' : ''}</option>
          ))}
        </select>
        <div className="flex overflow-hidden rounded-lg border" role="group" aria-label="View mode">
          <button
            type="button"
            onClick={() => setView('office')}
            aria-pressed={view === 'office'}
            className={`px-3 py-1.5 text-xs font-medium ${view === 'office' ? 'bg-violet-500 text-white' : 'text-slate-500 hover:text-slate-700 dark:hover:text-slate-300'}`}
          >
            <Building2 className="mr-1 inline h-3.5 w-3.5" /> Office View
          </button>
          <button
            type="button"
            onClick={() => setView('canvas')}
            aria-pressed={view === 'canvas'}
            className={`px-3 py-1.5 text-xs font-medium ${view === 'canvas' ? 'bg-violet-500 text-white' : 'text-slate-500 hover:text-slate-700 dark:hover:text-slate-300'}`}
          >
            <LayoutDashboard className="mr-1 inline h-3.5 w-3.5" /> Canvas View
          </button>
        </div>
        {selectedRun && (
          <span className={`rounded-full px-2.5 py-1 text-[11px] font-medium ${STATUS_CHIP[selectedRun.status] || STATUS_CHIP.skipped}`}>
            latest run: {selectedRun.status.replace(/_/g, ' ')}
          </span>
        )}
        {runLoading && <Loader2 className="h-3.5 w-3.5 animate-spin text-slate-400" />}
        <div className="ml-auto flex items-center gap-2">
          {selectedRun && (
            <button type="button" onClick={openInspector} className="rounded-md border px-3 py-1.5 text-xs font-medium hover:bg-muted">
              Open Desk Inspector
            </button>
          )}
          {onOpenStudio && workflow && (
            <button type="button" onClick={() => onOpenStudio(workflow.id)} className="flex items-center gap-1 rounded-md border px-3 py-1.5 text-xs font-medium hover:bg-muted">
              <ExternalLink className="h-3.5 w-3.5" /> Edit in Studio
            </button>
          )}
        </div>
      </div>

      {runError && <p className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-900 dark:bg-red-950 dark:text-red-300">{runError}</p>}
      {!selectedRun && !runLoading && workflow && (
        <p className="rounded-md border border-dashed px-3 py-2 text-xs text-slate-500">
          This workflow has not run yet. Run it from the Studio or let a trigger fire — statuses appear here live.
        </p>
      )}

      {view === 'office' ? (
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {roomGroups.map(room => (
            <section key={room.id} className="rounded-xl border bg-background p-4">
              <header className="mb-3">
                <h3 className="text-sm font-semibold">{room.name}</h3>
                <p className="text-xs text-slate-500">{room.hint}</p>
              </header>
              <ul className="space-y-2">
                {room.items.map(node => {
                  const step = statusByNode.get(node.id)
                  const status = step?.status || 'idle'
                  return (
                    <li key={node.id}>
                      <button
                        type="button"
                        onClick={openInspector}
                        className="flex w-full items-center gap-2 rounded-lg border px-3 py-2 text-left transition-colors hover:bg-muted"
                        aria-label={`${node.label}: ${STATUS_LABEL[status] || 'Idle'}`}
                      >
                        <span className={`h-2 w-2 shrink-0 rounded-full ${STATUS_DOT[status] || 'bg-slate-300'}`} />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-xs font-medium">{node.label}</span>
                          <span className="block text-[11px] text-slate-500">{node.type.replace(/_/g, ' ')}</span>
                        </span>
                        <span className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium ${STATUS_CHIP[status] || STATUS_CHIP.skipped}`}>
                          {STATUS_LABEL[status] || 'Idle'}
                        </span>
                      </button>
                    </li>
                  )
                })}
              </ul>
            </section>
          ))}
          {roomGroups.length === 0 && (
            <p className="text-xs text-slate-500">This workflow has no nodes yet — add some in the Studio.</p>
          )}
        </div>
      ) : (
        <div className="h-[460px] overflow-hidden rounded-xl border bg-background">
          <ReactFlow
            nodes={flowNodes}
            edges={flowEdges}
            nodeTypes={dualNodeTypes}
            fitView
            nodesConnectable={false}
            nodesDraggable={false}
            elementsSelectable
            proOptions={{ hideAttribution: true }}
            onNodeClick={openInspector}
          >
            <Background variant={BackgroundVariant.Dots} gap={18} size={1} />
            <Controls showInteractive={false} />
          </ReactFlow>
        </div>
      )}

      <OfficeDeskInspector
        runId={inspectorOpen && selectedRun ? selectedRun.id : null}
        open={inspectorOpen && Boolean(selectedRun)}
        onClose={() => setInspectorOpen(false)}
        accentLabel={workflow ? `${workflow.name} — Desk Inspector` : 'Desk Inspector'}
      />
    </div>
  )
}
