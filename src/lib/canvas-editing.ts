import type { WorkflowDefinition, WorkflowNode, WorkflowEdge } from './types'

export const MAX_CANVAS_HISTORY = 100
export const MAX_CANVAS_CLIPBOARD_NODES = 100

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
