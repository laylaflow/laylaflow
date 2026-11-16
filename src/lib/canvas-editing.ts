import { withAttachedSubNodes } from './sub-nodes'
import { referencedNodeIds, remapNodeReferences } from '@/lib/node-references'
import type { WorkflowDefinition, WorkflowNode, WorkflowEdge } from './types'

export const MAX_CANVAS_HISTORY = 100
export const MAX_CANVAS_CLIPBOARD_NODES = 100

export interface CanvasHistoryState {
  undo: WorkflowDefinition[]
  redo: WorkflowDefinition[]
}

export function createCanvasHistory(): CanvasHistoryState {
  return { undo: [], redo: [] }
}

export function recordCanvasHistory(history: CanvasHistoryState, previous: WorkflowDefinition): void {
  history.undo.push(structuredClone(previous))
  if (history.undo.length > MAX_CANVAS_HISTORY) history.undo.shift()
  history.redo = []
}

export function takeCanvasUndo(history: CanvasHistoryState, current: WorkflowDefinition): WorkflowDefinition | null {
  const previous = history.undo.pop()
  if (!previous) return null
  history.redo.push(structuredClone(current))
  return structuredClone(previous)
}

export function takeCanvasRedo(history: CanvasHistoryState, current: WorkflowDefinition): WorkflowDefinition | null {
  const next = history.redo.pop()
  if (!next) return null
  history.undo.push(structuredClone(current))
  if (history.undo.length > MAX_CANVAS_HISTORY) history.undo.shift()
  return structuredClone(next)
}

export function cloneCanvasSelection(
  definition: WorkflowDefinition,
  selectedIds: string[],
  offset = { x: 40, y: 40 },
): { nodes: WorkflowNode[]; edges: WorkflowEdge[] } {
  const selected = new Set(withAttachedSubNodes(definition, selectedIds))
  const originals = definition.nodes.filter(node => selected.has(node.id)).slice(0, MAX_CANVAS_CLIPBOARD_NODES)
  const idMap = new Map(originals.map(node => [node.id, `node-${crypto.randomUUID()}`]))
  const nodes = originals.map(node => ({
    ...structuredClone(node),
    id: idMap.get(node.id)!,
    position: { x: node.position.x + offset.x, y: node.position.y + offset.y },
    data: remapNodeReferences(structuredClone(node.data ?? {}), idMap),
  }))
  const edges = definition.edges
    .filter(edge => idMap.has(edge.source) && idMap.has(edge.target))
    .map(edge => ({
      ...structuredClone(edge),
      id: `e-${crypto.randomUUID()}`,
      source: idMap.get(edge.source)!,
      target: idMap.get(edge.target)!,
    }))
  return { nodes, edges }
}

export { autoLayoutWorkflow } from '@/lib/auto-layout'

export interface CanvasClipboard {
  nodes: WorkflowNode[]
  edges: WorkflowEdge[]
  /** Workflow the steps were copied from. */
  sourceWorkflowId?: string
  /** Steps that were NOT copied but that the copied steps read from. */
  outsideRefs?: Array<{ id: string; label: string }>
}

/** Copy a bounded selection while retaining only edges whose endpoints are copied. */
export function createCanvasClipboard(definition: WorkflowDefinition, selectedIds: string[], sourceWorkflowId?: string): CanvasClipboard {
  const selected = new Set(withAttachedSubNodes(definition, selectedIds))
  const nodes = definition.nodes.filter(node => selected.has(node.id)).slice(0, MAX_CANVAS_CLIPBOARD_NODES)
  const copiedIds = new Set(nodes.map(node => node.id))
  const others = new Map(definition.nodes.filter(node => !copiedIds.has(node.id)).map(node => [node.id, String(node.data?.label ?? node.type)]))
  const outside = new Set<string>()
  for (const node of nodes) for (const id of referencedNodeIds(node.data ?? {}, new Set(others.keys()))) outside.add(id)
  return {
    nodes: structuredClone(nodes),
    edges: structuredClone(definition.edges.filter(edge => copiedIds.has(edge.source) && copiedIds.has(edge.target)).slice(0, 500)),
    ...(sourceWorkflowId ? { sourceWorkflowId } : {}),
    ...(outside.size ? { outsideRefs: [...outside].slice(0, 20).map(id => ({ id, label: others.get(id)!.slice(0, 80) })) } : {}),
  }
}

export interface PasteWarnings {
  /** Labels of steps the pasted steps read from that do not exist in this workflow. */
  missingReferences: string[]
  /** Pasted steps that carry a saved connection chosen in another workflow. */
  connectionSteps: number
}

/** What to tell the user after pasting: references that now point at nothing, and connections to re-check. */
export function pasteWarnings(clipboard: CanvasClipboard, target: WorkflowDefinition, targetWorkflowId: string | null): PasteWarnings {
  const present = new Set(target.nodes.map(node => node.id))
  const missingReferences = (clipboard.outsideRefs ?? []).filter(ref => !present.has(ref.id)).map(ref => ref.label)
  const elsewhere = Boolean(clipboard.sourceWorkflowId) && clipboard.sourceWorkflowId !== targetWorkflowId
  const connectionSteps = elsewhere
    ? clipboard.nodes.filter(node => String(node.data?.credentialId ?? node.data?.credential_id ?? '').trim() !== '').length
    : 0
  return { missingReferences, connectionSteps }
}

/** Parse only bounded FlowPilot canvas clipboard payloads; never trust pasted IDs or endpoints. */
export function parseCanvasClipboard(raw: string): CanvasClipboard | null {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 1_000_000) return null
  try {
    const value: unknown = JSON.parse(raw)
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null
    const payload = value as Record<string, unknown>
    if (!Array.isArray(payload.nodes) || !Array.isArray(payload.edges)) return null
    if (payload.nodes.length === 0 || payload.nodes.length > MAX_CANVAS_CLIPBOARD_NODES || payload.edges.length > 500) return null

    const ids = new Set<string>()
    const nodes: WorkflowNode[] = []
    for (const rawNode of payload.nodes) {
      if (!rawNode || typeof rawNode !== 'object' || Array.isArray(rawNode)) return null
      const node = rawNode as Record<string, unknown>
      const position = node.position as Record<string, unknown> | null
      if (typeof node.id !== 'string' || !node.id || node.id.length > 200 || ids.has(node.id)) return null
      if (typeof node.type !== 'string' || !node.type || node.type.length > 100) return null
      if (!position || typeof position !== 'object' || !Number.isFinite(position.x) || !Number.isFinite(position.y)) return null
      if (!node.data || typeof node.data !== 'object' || Array.isArray(node.data)) return null
      ids.add(node.id)
      nodes.push(structuredClone(node) as unknown as WorkflowNode)
    }

    const edges: WorkflowEdge[] = []
    const edgeIds = new Set<string>()
    for (const rawEdge of payload.edges) {
      if (!rawEdge || typeof rawEdge !== 'object' || Array.isArray(rawEdge)) return null
      const edge = rawEdge as Record<string, unknown>
      if (typeof edge.id !== 'string' || !edge.id || edge.id.length > 200 || edgeIds.has(edge.id)) return null
      if (typeof edge.source !== 'string' || typeof edge.target !== 'string' || !ids.has(edge.source) || !ids.has(edge.target)) return null
      if (edge.sourceHandle != null && typeof edge.sourceHandle !== 'string') return null
      if (edge.targetHandle != null && typeof edge.targetHandle !== 'string') return null
      edgeIds.add(edge.id)
      edges.push(structuredClone(edge) as unknown as WorkflowEdge)
    }
    const sourceWorkflowId = typeof payload.sourceWorkflowId === 'string' && payload.sourceWorkflowId.length <= 200 ? payload.sourceWorkflowId : undefined
    const outsideRefs = Array.isArray(payload.outsideRefs)
      ? payload.outsideRefs.slice(0, 20).flatMap(raw => {
          const ref = raw as Record<string, unknown> | null
          return ref && typeof ref.id === 'string' && ref.id.length <= 200 && typeof ref.label === 'string' ? [{ id: ref.id, label: ref.label.slice(0, 80) }] : []
        })
      : undefined
    return { nodes, edges, ...(sourceWorkflowId ? { sourceWorkflowId } : {}), ...(outsideRefs?.length ? { outsideRefs } : {}) }
  } catch {
    return null
  }
}

/** Clone a validated clipboard graph with fresh IDs and remapped internal edges. */
export function instantiateCanvasClipboard(
  clipboard: CanvasClipboard,
  offset = { x: 48, y: 48 },
  createId: () => string = () => crypto.randomUUID(),
): CanvasClipboard {
  const idMap = new Map(clipboard.nodes.map(node => [node.id, `node-${createId()}`]))
  const nodes = clipboard.nodes.map(node => ({
    ...structuredClone(node),
    id: idMap.get(node.id)!,
    position: { x: node.position.x + offset.x, y: node.position.y + offset.y },
    data: remapNodeReferences(structuredClone(node.data ?? {}), idMap),
  }))
  const edges = clipboard.edges
    .filter(edge => idMap.has(edge.source) && idMap.has(edge.target))
    .map(edge => ({
      ...structuredClone(edge),
      id: `e-${createId()}`,
      source: idMap.get(edge.source)!,
      target: idMap.get(edge.target)!,
    }))
  return { nodes, edges }
}
