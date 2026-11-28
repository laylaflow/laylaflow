/**
 * Typed ports — registry + mismatch detection.
 *
 * Confirms the typed-ports registry correctly identifies compatible and
 * incompatible edges, handles wildcard '*' handles, and returns 'unknown'
 * for legacy node types or missing ports (so the UI never penalizes the
 * user for gaps in the registry).
 */
import { describe, it, expect } from 'bun:test'
import { computeEdgeTypeVerdicts, findTypeMismatches } from '@/lib/typed-ports'
import type { WorkflowDefinition, WorkflowNode, WorkflowEdge } from '@/lib/types'

function node(id: string, type: WorkflowNode['type']): WorkflowNode {
  return { id, type, position: { x: 0, y: 0 }, data: { label: id } }
}

function edge(id: string, source: string, target: string, sourceHandle?: string, targetHandle?: string): WorkflowEdge {
  return {
    id,
    source,
    target,
    ...(sourceHandle ? { sourceHandle } : {}),
    ...(targetHandle ? { targetHandle } : {}),
  }
}

function def(nodes: WorkflowNode[], edges: WorkflowEdge[]): WorkflowDefinition {
  return { nodes, edges, variables: [] }
}

describe('Typed ports — registry + mismatch detection', () => {
  it('returns an empty array for a workflow with no edges', () => {
    expect(computeEdgeTypeVerdicts(def([node('t', 'manual_trigger')], []))).toEqual([])
  })

  it('returns "unknown" when a node type is not in the registry', () => {
    // 'action' is the legacy type and IS in the registry. Use a fake type
    // to test the unknown path: cast an arbitrary string.
    const fakeType = 'totally_made_up_type' as unknown as WorkflowNode['type']
    const d = def(
      [node('t', 'manual_trigger'), { id: 'a', type: fakeType, position: { x: 0, y: 0 }, data: {} }],
      [edge('e1', 't', 'a')],
    )
    const verdicts = computeEdgeTypeVerdicts(d)
    expect(verdicts).toHaveLength(1)
    expect(verdicts[0].verdict).toBe('unknown')
  })

  it('returns "unknown" when the source or target node is missing', () => {
    const d = def(
      [node('t', 'manual_trigger')],
      [edge('e1', 't', 'a-missing')],
    )
    const verdicts = computeEdgeTypeVerdicts(d)
    expect(verdicts[0].verdict).toBe('unknown')
    expect(verdicts[0].reason).toContain('missing')
  })

  it('marks webhook → slack_message as compatible (event is a subtype of object)', () => {
    // webhook emits 'event'; slack_message accepts 'string|object|any' on
    // its wildcard target. 'event' is a domain JSON object, so it is
    // assignable to 'object' on the target side. Compatible.
    const d = def(
      [node('w', 'webhook_trigger'), node('s', 'slack_message')],
      [edge('e1', 'w', 's')],
    )
    const verdicts = computeEdgeTypeVerdicts(d)
    expect(verdicts[0].verdict).toBe('compatible')
  })

  it('marks webhook → iterator as a mismatch (event is not assignable to array)', () => {
    // iterator expects an array; webhook emits an event (a JSON object,
    // not an array). This is a real mismatch — you can't iterate an event.
    const d = def(
      [node('w', 'webhook_trigger'), node('it', 'iterator')],
      [edge('e1', 'w', 'it')],
    )
    const verdicts = computeEdgeTypeVerdicts(d)
    expect(verdicts[0].verdict).toBe('mismatch')
    expect(verdicts[0].sourceType).toBe('event')
    expect(verdicts[0].reason).toContain('Expected')
    expect(verdicts[0].reason).toContain('source emits')
  })

  it('marks manual_trigger → http_request as compatible (event assignable to object)', () => {
    const d = def(
      [node('t', 'manual_trigger'), node('h', 'http_request')],
      [edge('e1', 't', 'h')],
    )
    const verdicts = computeEdgeTypeVerdicts(d)
    expect(verdicts[0].verdict).toBe('compatible')
  })

  it('marks condition true → slack_message as compatible (any source on condition)', () => {
    const d = def(
      [node('c', 'condition'), node('s', 'slack_message')],
      [edge('e1', 'c', 's', 'true')],
    )
    const verdicts = computeEdgeTypeVerdicts(d)
    expect(verdicts[0].verdict).toBe('compatible')
  })

  it('marks openai_completion → set_variable as compatible (ai_response assignable to object)', () => {
    // openai_completion emits 'string|ai_response'; set_variable accepts
    // 'object|any'. ai_response is a domain object type, so it's
    // assignable to 'object' on the target side → compatible.
    const d = def(
      [node('o', 'openai_completion'), node('v', 'set_variable')],
      [edge('e1', 'o', 'v')],
    )
    const verdicts = computeEdgeTypeVerdicts(d)
    expect(verdicts[0].verdict).toBe('compatible')
  })

  it('marks human_approval → slack_message as compatible (approval_result is a subtype of object)', () => {
    const d = def(
      [node('h', 'human_approval'), node('s', 'slack_message')],
      [edge('e1', 'h', 's')],
    )
    const verdicts = computeEdgeTypeVerdicts(d)
    expect(verdicts[0].verdict).toBe('compatible')
  })

  it('marks human_approval → iterator as a mismatch (approval_result not assignable to array)', () => {
    const d = def(
      [node('h', 'human_approval'), node('it', 'iterator')],
      [edge('e1', 'h', 'it')],
    )
    const verdicts = computeEdgeTypeVerdicts(d)
    expect(verdicts[0].verdict).toBe('mismatch')
  })

  it('findTypeMismatches returns only mismatched edges', () => {
    const d = def(
      [
        node('w', 'webhook_trigger'),
        node('it', 'iterator'),
        node('v', 'set_variable'),
      ],
      [
        edge('e1', 'w', 'it'), // mismatch (event not assignable to array)
        edge('e2', 'it', 'v'), // compatible (array assignable to object)
      ],
    )
    const mismatches = findTypeMismatches(d)
    expect(mismatches).toHaveLength(1)
    expect(mismatches[0].edgeId).toBe('e1')
  })

  it('handles router wildcard handles', () => {
    // Router has dynamic route handles (primary, secondary, ...). The
    // wildcard '*' on the source resolves. Router source is `[object, any]`
    // (concrete = [object]); slack_message target has concrete = [string,
    // object]. object→object assignable → compatible.
    const d = def(
      [node('r', 'router'), node('s', 'slack_message')],
      [edge('e1', 'r', 's', 'primary')],
    )
    const verdicts = computeEdgeTypeVerdicts(d)
    expect(verdicts[0].verdict).toBe('compatible')
  })
})
