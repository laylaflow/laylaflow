/**
 * Auto-Diagnostic Flow Correction — deterministic rules + apply flow.
 *
 * Confirms proposeAutoFix returns the right fix for the common
 * (sourceType, targetType) mismatches and null for unknown pairs, and
 * that applyAutoFix correctly injects the intermediary node + rewires
 * the edges. Tests use synthetic EdgeTypeVerdicts so they exercise the
 * rule table in isolation from the typed-ports registry's subtyping
 * rules (which may classify some pairs as compatible depending on
 * configuration).
 */
import { describe, it, expect } from 'bun:test'
import { proposeAutoFix, applyAutoFix, knownAutoFixPairs } from '@/lib/auto-fix'
import type { EdgeTypeVerdict } from '@/lib/typed-ports'
import type { WorkflowDefinition, WorkflowNode, WorkflowEdge } from '@/lib/types'

function node(id: string, type: WorkflowNode['type'], position: { x: number; y: number } = { x: 0, y: 0 }, data: Record<string, unknown> = { label: id }): WorkflowNode {
  return { id, type, position, data }
}

function edge(id: string, source: string, target: string): WorkflowEdge {
  return { id, source, target }
}

function def(nodes: WorkflowNode[], edges: WorkflowEdge[]): WorkflowDefinition {
  return { nodes, edges, variables: [] }
}

/** Build a synthetic mismatch verdict for testing the rule table directly. */
function mismatch(edgeId: string, sourceType: string, targetType: string): EdgeTypeVerdict {
  return {
    edgeId,
    verdict: 'mismatch',
    sourceType: sourceType as EdgeTypeVerdict['sourceType'],
    targetType: targetType as EdgeTypeVerdict['targetType'],
    reason: `Expected ${targetType}, source emits ${sourceType}`,
  }
}

describe('proposeAutoFix — deterministic rules', () => {
  it('returns null for a non-mismatch verdict', () => {
    const d = def(
      [node('w', 'webhook_trigger'), node('s', 'slack_message')],
      [edge('e1', 'w', 's')],
    )
    const v: EdgeTypeVerdict = {
      edgeId: 'e1',
      verdict: 'compatible',
      sourceType: 'event',
      targetType: 'object',
      reason: 'ok',
    }
    expect(proposeAutoFix(v, d)).toBeNull()
  })

  it('returns null when the edge id is missing', () => {
    const d = def(
      [node('w', 'webhook_trigger'), node('s', 'slack_message')],
      [edge('e1', 'w', 's')],
    )
    expect(proposeAutoFix(mismatch('does-not-exist', 'event', 'string'), d)).toBeNull()
  })

  it('returns null for an unknown (sourceType, targetType) pair', () => {
    const d = def(
      [node('h', 'human_approval'), node('it', 'iterator')],
      [edge('e1', 'h', 'it')],
    )
    expect(proposeAutoFix(mismatch('e1', 'approval_result', 'array'), d)).toBeNull()
  })

  it('proposes a set_variable injection for event → string', () => {
    const d = def(
      [node('w', 'webhook_trigger', { x: 0, y: 0 }), node('o', 'openai_completion', { x: 200, y: 100 })],
      [edge('e1', 'w', 'o')],
    )
    const proposal = proposeAutoFix(mismatch('e1', 'event', 'string'), d)
    expect(proposal).not.toBeNull()
    expect(proposal!.kind).toBe('inject_set_variable')
    expect(proposal!.node.type).toBe('set_variable')
    expect(proposal!.removeEdgeIds).toEqual(['e1'])
    expect(proposal!.addEdges).toHaveLength(2)
    expect(proposal!.addEdges[0].source).toBe('w')
    expect(proposal!.addEdges[0].target).toBe(proposal!.node.id)
    expect(proposal!.addEdges[1].source).toBe(proposal!.node.id)
    expect(proposal!.addEdges[1].target).toBe('o')
  })

  it('proposes an iterator injection for object → array', () => {
    const d = def(
      [node('h', 'http_request'), node('it', 'iterator')],
      [edge('e1', 'h', 'it')],
    )
    const proposal = proposeAutoFix(mismatch('e1', 'object', 'array'), d)
    expect(proposal).not.toBeNull()
    expect(proposal!.kind).toBe('inject_iterator')
    expect(proposal!.node.type).toBe('iterator')
  })

  it('proposes a mapper extraction for ai_response → string', () => {
    const d = def(
      [node('o', 'openai_completion'), node('m', 'mapper')],
      [edge('e1', 'o', 'm')],
    )
    const proposal = proposeAutoFix(mismatch('e1', 'ai_response', 'string'), d)
    expect(proposal).not.toBeNull()
    expect(proposal!.kind).toBe('inject_mapper_extract')
    expect(proposal!.node.type).toBe('mapper')
  })

  it('proposes a set_variable wrap for ai_response → object', () => {
    const d = def(
      [node('o', 'openai_completion'), node('m', 'mapper')],
      [edge('e1', 'o', 'm')],
    )
    const proposal = proposeAutoFix(mismatch('e1', 'ai_response', 'object'), d)
    expect(proposal).not.toBeNull()
    expect(proposal!.kind).toBe('inject_set_variable')
  })

  it('proposes a mapper stringify for object → string', () => {
    const d = def(
      [node('h', 'http_request'), node('o', 'openai_completion')],
      [edge('e1', 'h', 'o')],
    )
    const proposal = proposeAutoFix(mismatch('e1', 'object', 'string'), d)
    expect(proposal).not.toBeNull()
    expect(proposal!.kind).toBe('inject_mapper_stringify')
    expect(proposal!.node.type).toBe('mapper')
  })

  it('knownAutoFixPairs lists all the (source, target) pairs the rules cover', () => {
    const pairs = knownAutoFixPairs()
    expect(pairs.length).toBeGreaterThan(0)
    for (const p of pairs) {
      expect(p.sourceType.length).toBeGreaterThan(0)
      expect(p.targetType.length).toBeGreaterThan(0)
    }
    expect(pairs).toContainEqual({ sourceType: 'event', targetType: 'string' })
    expect(pairs).toContainEqual({ sourceType: 'object', targetType: 'string' })
    expect(pairs).toContainEqual({ sourceType: 'object', targetType: 'array' })
    expect(pairs).toContainEqual({ sourceType: 'ai_response', targetType: 'string' })
    expect(pairs).toContainEqual({ sourceType: 'ai_response', targetType: 'object' })
  })

  it('the proposal description and mapping hint are non-empty strings', () => {
    const d = def(
      [node('w', 'webhook_trigger'), node('o', 'openai_completion')],
      [edge('e1', 'w', 'o')],
    )
    const proposal = proposeAutoFix(mismatch('e1', 'event', 'string'), d)!
    expect(proposal.description.length).toBeGreaterThan(0)
    expect(proposal.mappingHint.length).toBeGreaterThan(0)
  })
})

describe('applyAutoFix — pure function', () => {
  it('injects the intermediary node and rewires the edges', () => {
    const d = def(
      [node('w', 'webhook_trigger', { x: 0, y: 0 }), node('o', 'openai_completion', { x: 200, y: 100 })],
      [edge('e1', 'w', 'o')],
    )
    const proposal = proposeAutoFix(mismatch('e1', 'event', 'string'), d)!
    const result = applyAutoFix(d, proposal)
    expect(result.nodes).toHaveLength(3)
    expect(result.edges).toHaveLength(2)
    expect(result.nodes.some(n => n.id === proposal.node.id)).toBe(true)
    expect(result.edges.some(e => e.id === 'e1')).toBe(false)
    expect(result.edges.some(e => e.source === 'w' && e.target === proposal.node.id)).toBe(true)
    expect(result.edges.some(e => e.source === proposal.node.id && e.target === 'o')).toBe(true)
  })

  it('does not mutate the input definition', () => {
    const d = def(
      [node('w', 'webhook_trigger', { x: 0, y: 0 }), node('o', 'openai_completion', { x: 200, y: 100 })],
      [edge('e1', 'w', 'o')],
    )
    const proposal = proposeAutoFix(mismatch('e1', 'event', 'string'), d)!
    const originalNodes = [...d.nodes]
    const originalEdges = [...d.edges]
    applyAutoFix(d, proposal)
    expect(d.nodes).toEqual(originalNodes)
    expect(d.edges).toEqual(originalEdges)
  })

  it('places the new node at the midpoint between source and target', () => {
    const d = def(
      [node('w', 'webhook_trigger', { x: 0, y: 0 }), node('o', 'openai_completion', { x: 200, y: 100 })],
      [edge('e1', 'w', 'o')],
    )
    const proposal = proposeAutoFix(mismatch('e1', 'event', 'string'), d)!
    expect(proposal.node.position.x).toBe(100)
    expect(proposal.node.position.y).toBe(50)
  })

  it('preserves the original edge handles in the rewired edges', () => {
    const d: WorkflowDefinition = {
      nodes: [
        { id: 'c', type: 'condition', position: { x: 0, y: 0 }, data: { label: 'cond' } },
        { id: 'o', type: 'openai_completion', position: { x: 200, y: 100 }, data: { label: 'openai' } },
      ],
      edges: [
        { id: 'e1', source: 'c', target: 'o', sourceHandle: 'true', targetHandle: undefined },
      ],
      variables: [],
    }
    const proposal = proposeAutoFix(mismatch('e1', 'event', 'string'), d)!
    expect(proposal.addEdges[0].sourceHandle).toBe('true')
    // The second edge has no sourceHandle because the new node has no
    // explicit handles.
    expect(proposal.addEdges[1].sourceHandle).toBeUndefined()
  })
})
