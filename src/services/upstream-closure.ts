import type { WorkflowDefinition } from '@/lib/types'

/**
 * Compute the set of nodes that transitively feed a chosen node, EXCLUDING
 * the chosen node itself — the exact checkpoint set a "run from this step"
 * replay must carry so the chosen node re-executes with its real upstream
 * results while everything from it onward re-runs.
 *
 * Pure function over the definition graph. Deliberately defensive about
 * malformed edges (dangling source/target ids, self-loops, duplicate edges):
 * the canvas is user-authored and a historical snapshot may predate editor
 * validation, so the closure must never loop forever or throw on dirty data.
 *
 * Nodes that are NOT part of the reachable upstream (parallel branches,
 * disconnected islands) are excluded: the engine will run them fresh as the
 * new execution reaches them, which matches plain-replay semantics.
 */
export function computeUpstreamNodeIds(
  definition: WorkflowDefinition,
  fromNodeId: string,
): string[] {
  if (!definition || !Array.isArray(definition.edges)) return []

  // Reverse adjacency: target -> sources.
  const feeders = new Map<string, string[]>()
  for (const edge of definition.edges) {
    if (!edge || typeof edge.source !== 'string' || typeof edge.target !== 'string') continue
    if (edge.source === edge.target) continue
    const list = feeders.get(edge.target)
    if (list) {
      if (!list.includes(edge.source)) list.push(edge.source)
    } else {
      feeders.set(edge.target, [edge.source])
    }
  }

  // Reverse BFS from the chosen node. The chosen node itself starts the walk
  // but is never added to the result.
  const result = new Set<string>()
  const queue: string[] = [fromNodeId]
  const visited = new Set<string>([fromNodeId])
  while (queue.length > 0) {
    const current = queue.shift() as string
    const upstream = feeders.get(current)
    if (!upstream) continue
    for (const node of upstream) {
      if (visited.has(node)) continue
      visited.add(node)
      result.add(node)
      queue.push(node)
    }
  }
  return Array.from(result)
}

/**
 * Validate that a node id refers to an existing node in the definition.
 * Returns false for malformed definitions so the route can reject cleanly.
 */
export function definitionHasNode(definition: WorkflowDefinition, nodeId: string): boolean {
  if (!definition || !Array.isArray(definition.nodes)) return false
  return definition.nodes.some((node) => node && typeof node.id === 'string' && node.id === nodeId)
}
