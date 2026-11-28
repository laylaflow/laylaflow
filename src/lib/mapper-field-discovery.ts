import type { WorkflowEdge } from '@/lib/types'

export interface MapperFieldOption {
  nodeId: string
  path: string
  type: string
}

const BLOCKED_KEYS = new Set(['__proto__', 'prototype', 'constructor'])

/** Returns only transitive predecessors of the mapper; disconnected nodes are excluded. */
export function getUpstreamNodeIds(mapperNodeId: string, edges: WorkflowEdge[]): Set<string> {
  const predecessors = new Map<string, string[]>()
  for (const edge of edges) {
    predecessors.set(edge.target, [...(predecessors.get(edge.target) || []), edge.source])
  }

  const visited = new Set<string>()
  const pending = [...(predecessors.get(mapperNodeId) || [])]
  while (pending.length) {
    const current = pending.pop()!
    if (current === mapperNodeId || visited.has(current)) continue
    visited.add(current)
    pending.push(...(predecessors.get(current) || []))
  }
  return visited
}

/** Flattens bounded, redacted node output into selectable paths without traversing unsafe keys. */
export function flattenMapperOutput(nodeId: string, value: unknown, maxDepth = 5, maxFields = 500): MapperFieldOption[] {
  const fields: MapperFieldOption[] = []
  const visit = (current: unknown, prefix: string, depth: number) => {
    if (depth > maxDepth || current === null || typeof current !== 'object') return
    const entries: Array<[string, unknown]> = Array.isArray(current)
      ? current.map((item, index) => [String(index), item])
      : Object.entries(current as Record<string, unknown>)
    for (const [key, child] of entries) {
      if (fields.length >= maxFields) return
      if (!key || key.length > 256 || BLOCKED_KEYS.has(key) || key.includes('.') || /[\[\]]/.test(key)) continue
      const path = prefix ? `${prefix}.${key}` : key
      fields.push({ nodeId, path, type: Array.isArray(child) ? 'array' : child === null ? 'null' : typeof child })
      if (child && typeof child === 'object') visit(child, path, depth + 1)
    }
  }
  visit(value, '', 0)
  return fields
}

export function discoverMapperFields(
  mapperNodeId: string,
  edges: WorkflowEdge[],
  outputs: Array<{ nodeId: string; status: string; output: unknown }>,
  maxFields = 500,
): MapperFieldOption[] {
  const upstream = getUpstreamNodeIds(mapperNodeId, edges)
  const result: MapperFieldOption[] = []
  for (const item of outputs) {
    if (item.status !== 'success' || !upstream.has(item.nodeId)) continue
    result.push(...flattenMapperOutput(item.nodeId, item.output, 5, maxFields - result.length))
    if (result.length >= maxFields) return result.slice(0, maxFields)
  }
  return result
}
