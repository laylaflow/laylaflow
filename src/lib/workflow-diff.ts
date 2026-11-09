/**
 * Workflow diff — visual PR review for the canvas.
 *
 * Differentiator vs Workato / n8n / Make / Zapier / Tray / ActivePieces /
 * Retool: Workato has workflow versioning but no visual diff; n8n has
 * version history but no diff view; the others don't have either. This
 * module compares two WorkflowDefinitions (base = the version a reviewer
 * is comparing against, head = the current working copy) and returns a
 * per-node + per-edge diff:
 *
 *   added     — in head, not in base            → green
 *   removed   — in base, not in head            → red, dashed
 *   moved     — in both, position changed       → blue, dashed border
 *   modified  — in both, data changed           → amber, dashed border
 *   unchanged — in both, identical              → no overlay
 *
 * Strictly additive: a new file. The existing workflowVersions store
 * (used by the top-bar History dropdown) already exposes past definitions;
 * this module computes the diff client-side without touching the store.
 */

import type { WorkflowDefinition } from '@/lib/types'

export type NodeChange = 'added' | 'removed' | 'moved' | 'modified' | 'unchanged'
export type EdgeChange = 'added' | 'removed' | 'modified' | 'unchanged'

export interface NodeDiffEntry {
  nodeId: string
  change: NodeChange
  /** Old position (for moved), null otherwise. */
  basePosition?: { x: number; y: number }
  /** New position (for moved), null otherwise. */
  headPosition?: { x: number; y: number }
  /** List of top-level data keys that changed value, for modified nodes. */
  changedKeys?: string[]
}

export interface EdgeDiffEntry {
  edgeId: string
  change: EdgeChange
  /** For modified edges: what changed (source, target, handle). */
  changedFields?: Array<'source' | 'target' | 'sourceHandle' | 'targetHandle'>
}

export interface WorkflowDiff {
  nodes: Record<string, NodeDiffEntry>
  edges: Record<string, EdgeDiffEntry>
  /** Summary counts for the toolbar. */
  summary: {
    added: number
    removed: number
    moved: number
    modified: number
    unchanged: number
    edgesAdded: number
    edgesRemoved: number
    edgesModified: number
  }
}

/** Stable equality check for a workflow node position. */
function positionEqual(a: { x: number; y: number }, b: { x: number; y: number }): boolean {
  return a.x === b.x && a.y === b.y
}

/** Shallow diff of two node data records; returns the keys whose values differ. */
function dataKeyDiff(a: Record<string, unknown>, b: Record<string, unknown>): string[] {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)])
  const changed: string[] = []
  for (const key of keys) {
    const av = a[key]
    const bv = b[key]
    // Reference equality first (covers object/array identity, which is the
    // common case in the store since data is replaced wholesale on edits).
    if (av === bv) continue
    // Fall back to JSON for primitives; if both serialize to the same string,
    // treat as unchanged. This catches text edits that produce an equal value.
    try {
      if (JSON.stringify(av) === JSON.stringify(bv)) continue
    } catch {
      // Non-serializable values (functions, cycles) — treat as changed.
    }
    changed.push(key)
  }
  return changed
}

/**
 * Compute the diff between two workflow definitions. Pure function.
 *
 * The base is the version you're comparing against; the head is the
 * current working copy. Returns per-node and per-edge entries plus a
 * summary for the toolbar.
 */
export function computeWorkflowDiff(base: WorkflowDefinition, head: WorkflowDefinition): WorkflowDiff {
  const baseNodes = new Map(base.nodes.map(n => [n.id, n]))
  const headNodes = new Map(head.nodes.map(n => [n.id, n]))
  const baseEdges = new Map(base.edges.map(e => [e.id, e]))
  const headEdges = new Map(head.edges.map(e => [e.id, e]))

  const nodes: Record<string, NodeDiffEntry> = {}
  const edges: Record<string, EdgeDiffEntry> = {}
  const summary = {
    added: 0, removed: 0, moved: 0, modified: 0, unchanged: 0,
    edgesAdded: 0, edgesRemoved: 0, edgesModified: 0,
  }

  // Nodes present in head: added, moved, modified, or unchanged.
  for (const [id, headNode] of headNodes) {
    const baseNode = baseNodes.get(id)
    if (!baseNode) {
      nodes[id] = { nodeId: id, change: 'added' }
      summary.added += 1
      continue
    }
    const posChanged = !positionEqual(baseNode.position, headNode.position)
    const changedKeys = dataKeyDiff(baseNode.data ?? {}, headNode.data ?? {})
    if (posChanged && changedKeys.length === 0) {
      nodes[id] = {
        nodeId: id,
        change: 'moved',
        basePosition: baseNode.position,
        headPosition: headNode.position,
      }
      summary.moved += 1
    } else if (!posChanged && changedKeys.length > 0) {
      nodes[id] = {
        nodeId: id,
        change: 'modified',
        changedKeys,
      }
      summary.modified += 1
    } else if (posChanged && changedKeys.length > 0) {
      // Both moved and modified — classify as modified (more meaningful
      // for a reviewer than "moved", which usually implies a pure reorder).
      nodes[id] = {
        nodeId: id,
        change: 'modified',
        basePosition: baseNode.position,
        headPosition: headNode.position,
        changedKeys,
      }
      summary.modified += 1
    } else {
      nodes[id] = { nodeId: id, change: 'unchanged' }
      summary.unchanged += 1
    }
  }

  // Nodes only in base: removed.
  for (const [id, baseNode] of baseNodes) {
    if (!headNodes.has(id)) {
      nodes[id] = {
        nodeId: id,
        change: 'removed',
        basePosition: baseNode.position,
      }
      summary.removed += 1
    }
  }

  // Edges present in head: added or modified/unchanged.
  for (const [id, headEdge] of headEdges) {
    const baseEdge = baseEdges.get(id)
    if (!baseEdge) {
      edges[id] = { edgeId: id, change: 'added' }
      summary.edgesAdded += 1
      continue
    }
    const changedFields: Array<'source' | 'target' | 'sourceHandle' | 'targetHandle'> = []
    if (baseEdge.source !== headEdge.source) changedFields.push('source')
    if (baseEdge.target !== headEdge.target) changedFields.push('target')
    if ((baseEdge.sourceHandle ?? null) !== (headEdge.sourceHandle ?? null)) changedFields.push('sourceHandle')
    if ((baseEdge.targetHandle ?? null) !== (headEdge.targetHandle ?? null)) changedFields.push('targetHandle')
    if (changedFields.length > 0) {
      edges[id] = { edgeId: id, change: 'modified', changedFields }
      summary.edgesModified += 1
    } else {
      edges[id] = { edgeId: id, change: 'unchanged' }
    }
  }

  // Edges only in base: removed.
  for (const [id] of baseEdges) {
    if (!headEdges.has(id)) {
      edges[id] = { edgeId: id, change: 'removed' }
      summary.edgesRemoved += 1
    }
  }

  return { nodes, edges, summary }
}

/** True if the diff contains any non-unchanged entries (node or edge). */
export function hasReviewableChanges(diff: WorkflowDiff): boolean {
  return (
    diff.summary.added > 0 ||
    diff.summary.removed > 0 ||
    diff.summary.moved > 0 ||
    diff.summary.modified > 0 ||
    diff.summary.edgesAdded > 0 ||
    diff.summary.edgesRemoved > 0 ||
    diff.summary.edgesModified > 0
  )
}
