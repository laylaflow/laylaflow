/**
 * Snippets: groups of steps saved once and inserted into any workflow in the
 * organization. A snippet is shared, so it is scrubbed before it is stored:
 * saved-connection ids and pinned samples are dropped, and secret-looking
 * values are redacted. Pure functions; the API and the panel share them.
 */

import type { WorkflowEdge, WorkflowNode } from '@/lib/types'
import { CANVAS_NODE_FOOTPRINT } from '@/lib/canvas-graph'
import { redactSecrets, redactSensitive } from '@/lib/redaction'

export const MAX_SNIPPET_NODES = 100
export const MAX_SNIPPET_EDGES = 500
export const MAX_SNIPPET_NAME = 100
export const MAX_SNIPPET_DESCRIPTION = 500

export interface SnippetSummary {
  id: string
  name: string
  description: string
  node_count: number
  created_by: string
  created_at: string
}

export interface Snippet extends SnippetSummary {
  nodes: WorkflowNode[]
  edges: WorkflowEdge[]
}

function scrubStrings(value: unknown, depth = 0): unknown {
  if (depth > 12) return value
  if (typeof value === 'string') return redactSecrets(value)
  if (Array.isArray(value)) return value.map(item => scrubStrings(item, depth + 1))
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, item]) => [key, scrubStrings(item, depth + 1)]))
  return value
}

/** What is safe to share: no connection ids, no pinned samples, no secret-looking values. */
export function sanitizeSnippetNodes(nodes: readonly WorkflowNode[]): WorkflowNode[] {
  return nodes.map(node => {
    const { pinned: _pinned, credentialId: _a, credential_id: _b, ...rest } = (node.data ?? {}) as Record<string, unknown>
    void _pinned; void _a; void _b
    return { ...node, data: scrubStrings(redactSensitive(rest)) as Record<string, unknown> }
  })
}

/** How many saved connections would be dropped, so the user can be told. */
export function countDroppedConnections(nodes: readonly WorkflowNode[]): number {
  return nodes.filter(node => String(node.data?.credentialId ?? node.data?.credential_id ?? '').trim() !== '').length
}

/** Offset that puts the snippet's bounding box centre on a point. */
export function centreOffset(nodes: readonly WorkflowNode[], point: { x: number; y: number }, size = { width: 200, height: 64 }): { x: number; y: number } {
  if (nodes.length === 0) return { x: 0, y: 0 }
  const xs = nodes.map(n => n.position.x), ys = nodes.map(n => n.position.y)
  const cx = (Math.min(...xs) + Math.max(...xs) + size.width) / 2
  const cy = (Math.min(...ys) + Math.max(...ys) + size.height) / 2
  return { x: Math.round(point.x - cx), y: Math.round(point.y - cy) }
}

/**
 * Like centreOffset, but if the snippet would land on existing steps it steps
 * down until it fits in empty space, so inserting never covers anything.
 */
export function freeOffset(
  existing: ReadonlyArray<{ position: { x: number; y: number } }>,
  nodes: readonly WorkflowNode[],
  point: { x: number; y: number },
): { x: number; y: number } {
  const base = centreOffset(nodes, point)
  const { width, height } = CANVAS_NODE_FOOTPRINT
  const hits = (dy: number) => nodes.some(n => existing.some(e => Math.abs(e.position.x - (n.position.x + base.x)) < width && Math.abs(e.position.y - (n.position.y + base.y + dy)) < height))
  for (let step = 0; step < 60; step++) if (!hits(step * height)) return { x: base.x, y: base.y + step * height }
  return base
}
