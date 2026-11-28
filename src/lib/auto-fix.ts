/**
 * Auto-fix for typed-edge mismatches.
 *
 * A node never receives a typed value on its input port at run time. The
 * execution context is keyed by node id, and a node reads upstream data only
 * through an expression written in its own settings, for example
 * `$["node-id"].result`. The only mismatches the port registry can report are
 * therefore "this node expects a list": an Iterator (its `items` expression)
 * or an Aggregator (its `source` expression).
 *
 * The fix inserts a Formula node that wraps the source output in a list and,
 * when the target's own expression is still empty, points the target at it.
 * A target that already has an expression is never overwritten; the proposal
 * says so and leaves the choice to the user.
 *
 * Pure functions, unit-testable without a UI.
 */

import type { WorkflowDefinition, WorkflowNode, WorkflowEdge } from '@/lib/types'
import type { EdgeTypeVerdict } from '@/lib/typed-ports'

export type AutoFixKind = 'wrap_in_list' | 'ai_bridge'

export interface AutoFixProposal {
  kind: AutoFixKind
  /** Shown in the modal. */
  description: string
  /** The intermediary node to insert. */
  node: WorkflowNode
  addEdges: WorkflowEdge[]
  removeEdgeIds: string[]
  /** Settings to merge into the target node, set only when its field is empty. */
  targetPatch?: { nodeId: string; data: Record<string, unknown> }
  /** Where the user should look when they prefer to fix it by hand. */
  mappingHint: string
}

/** Target node types that read a list from an expression, and the field it lives in. */
export const LIST_EXPRESSION_FIELD: Record<string, string> = {
  iterator: 'items',
  aggregator: 'source',
}

/** Expression that reads a node's whole output in the execution context. */
export function nodeOutputRef(nodeId: string): string {
  return `$[${JSON.stringify(nodeId)}]`
}

function labelOf(node: WorkflowNode): string {
  return String(node.data?.label ?? node.type)
}

function rewire(edge: WorkflowEdge, newNodeId: string): { addEdges: WorkflowEdge[]; removeEdgeIds: string[] } {
  return {
    addEdges: [
      {
        id: `e-${crypto.randomUUID()}`,
        source: edge.source,
        target: newNodeId,
        ...(edge.sourceHandle ? { sourceHandle: edge.sourceHandle } : {}),
      },
      {
        id: `e-${crypto.randomUUID()}`,
        source: newNodeId,
        target: edge.target,
        ...(edge.targetHandle ? { targetHandle: edge.targetHandle } : {}),
      },
    ],
    removeEdgeIds: [edge.id],
  }
}

export function proposeAutoFix(
  verdict: EdgeTypeVerdict,
  definition: WorkflowDefinition,
): AutoFixProposal | null {
  if (verdict.verdict !== 'mismatch' || verdict.targetType !== 'array') return null
  const edge = definition.edges.find(e => e.id === verdict.edgeId)
  if (!edge) return null
  const source = definition.nodes.find(n => n.id === edge.source)
  const target = definition.nodes.find(n => n.id === edge.target)
  if (!source || !target) return null
  const field = LIST_EXPRESSION_FIELD[target.type]
  if (!field) return null

  const node: WorkflowNode = {
    id: `node-${crypto.randomUUID()}`,
    type: 'formula',
    position: {
      x: (source.position.x + target.position.x) / 2,
      y: (source.position.y + target.position.y) / 2,
    },
    data: { label: `List of ${labelOf(source)}`, expression: `[${nodeOutputRef(source.id)}]` },
  }

  const existing = target.data?.[field]
  const empty = existing === undefined || existing === null || String(existing).trim() === ''
  const fieldName = field === 'items' ? 'Items expression' : 'Source expression'
  const reference = `${nodeOutputRef(node.id)}.result`

  return {
    kind: 'wrap_in_list',
    description: empty
      ? `Insert a Formula node that wraps the output of ${labelOf(source)} in a list, and set ${labelOf(target)}'s ${fieldName} to read it.`
      : `Insert a Formula node that wraps the output of ${labelOf(source)} in a list. ${labelOf(target)} already has an ${fieldName}, so it is left unchanged; point it at ${reference} if you want it to use the list.`,
    node,
    ...rewire(edge, node.id),
    ...(empty ? { targetPatch: { nodeId: target.id, data: { [field]: reference } } } : {}),
    mappingHint: `Open ${labelOf(target)} and set its ${fieldName} to an expression that returns a list, for example ${nodeOutputRef(source.id)}.items`,
  }
}

/** Apply a proposal and return a new definition. Never mutates the input. */
export function applyAutoFix(definition: WorkflowDefinition, proposal: AutoFixProposal): WorkflowDefinition {
  const patch = proposal.targetPatch
  return {
    ...definition,
    nodes: [
      ...definition.nodes.map(n => (patch && n.id === patch.nodeId ? { ...n, data: { ...n.data, ...patch.data } } : n)),
      proposal.node,
    ],
    edges: [
      ...definition.edges.filter(e => !proposal.removeEdgeIds.includes(e.id)),
      ...proposal.addEdges,
    ],
  }
}

/** Target node types the deterministic fix covers. */
export function knownAutoFixTargets(): string[] {
  return Object.keys(LIST_EXPRESSION_FIELD)
}
