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
  const selected = new Set(selectedIds)
  const originals = definition.nodes.filter(node => selected.has(node.id)).slice(0, MAX_CANVAS_CLIPBOARD_NODES)
  const idMap = new Map(originals.map(node => [node.id, `node-${crypto.randomUUID()}`]))
  const nodes = originals.map(node => ({
    ...structuredClone(node),
    id: idMap.get(node.id)!,
    position: { x: node.position.x + offset.x, y: node.position.y + offset.y },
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

/** Deterministic left-to-right DAG layout. Cycles/invalid endpoints are kept in a final layer. */
export function autoLayoutWorkflow(definition: WorkflowDefinition): WorkflowDefinition {
  const ids = definition.nodes.map(node => node.id)
  const indegree = new Map(ids.map(id => [id, 0]))
  const outgoing = new Map(ids.map(id => [id, [] as string[]]))
  for (const edge of definition.edges) {
    if (!indegree.has(edge.source) || !indegree.has(edge.target)) continue
    outgoing.get(edge.source)!.push(edge.target)
    indegree.set(edge.target, indegree.get(edge.target)! + 1)
  }
  const layer = new Map(ids.map(id => [id, 0]))
  const queue = ids.filter(id => indegree.get(id) === 0)
  const visited = new Set<string>()
  while (queue.length) {
    const id = queue.shift()!
    if (visited.has(id)) continue
    visited.add(id)
    for (const target of outgoing.get(id) || []) {
      layer.set(target, Math.max(layer.get(target) || 0, (layer.get(id) || 0) + 1))
      indegree.set(target, indegree.get(target)! - 1)
      if (indegree.get(target) === 0) queue.push(target)
    }
  }
  const maxLayer = Math.max(0, ...layer.values())
  for (const id of ids) if (!visited.has(id)) layer.set(id, maxLayer + 1)
  const grouped = new Map<number, string[]>()
  for (const id of ids) {
    const depth = layer.get(id) || 0
    grouped.set(depth, [...(grouped.get(depth) || []), id])
  }
  const positions = new Map<string, { x: number; y: number }>()
  for (const [depth, members] of grouped) {
    members.forEach((id, index) => positions.set(id, { x: 80 + depth * 280, y: 80 + index * 160 }))
  }
  return {
    ...definition,
    nodes: definition.nodes.map(node => ({ ...node, position: positions.get(node.id) || node.position })),
  }
}


export interface CanvasClipboard {
  nodes: WorkflowNode[]
  edges: WorkflowEdge[]
}

/** Copy a bounded selection while retaining only edges whose endpoints are copied. */
export function createCanvasClipboard(definition: WorkflowDefinition, selectedIds: string[]): CanvasClipboard {
  const selected = new Set(selectedIds)
  const nodes = definition.nodes.filter(node => selected.has(node.id)).slice(0, MAX_CANVAS_CLIPBOARD_NODES)
  const copiedIds = new Set(nodes.map(node => node.id))
  return {
    nodes: structuredClone(nodes),
    edges: structuredClone(definition.edges.filter(edge => copiedIds.has(edge.source) && copiedIds.has(edge.target)).slice(0, 500)),
  }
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
    return { nodes, edges }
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
