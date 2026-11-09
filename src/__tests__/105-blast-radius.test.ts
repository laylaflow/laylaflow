/**
 * Blast radius — downstream closure computation.
 *
 * Confirms the failure simulator walks edges forward, stops at
 * human_approval gates, and includes both the failed node and every
 * downstream node in the impacted set.
 */
import { describe, it, expect, beforeEach } from 'bun:test'
import { useBlastRadiusStore } from '@/lib/blast-radius'
import type { WorkflowDefinition } from '@/lib/types'

function makeDefinition(nodes: Array<{ id: string; type: string }>, edges: Array<{ id: string; source: string; target: string }>): WorkflowDefinition {
  return {
    nodes: nodes.map(n => ({ id: n.id, type: n.type as WorkflowDefinition['nodes'][0]['type'], position: { x: 0, y: 0 }, data: { label: n.id } })),
    edges: edges.map(e => ({ id: e.id, source: e.source, target: e.target })),
    variables: [],
  }
}

describe('Blast radius — toggle and compute impacted closure', () => {
  // The store uses module-level Set instances; reset between tests.
  beforeEach(() => {
    useBlastRadiusStore.getState().clear()
  })

  it('marks only the failed node when it has no downstream', () => {
    const def = makeDefinition(
      [{ id: 't', type: 'manual_trigger' }, { id: 'a', type: 'http_request' }],
      [{ id: 'e1', source: 't', target: 'a' }],
    )
    useBlastRadiusStore.getState().toggleNode('t', def)
    const state = useBlastRadiusStore.getState()
    expect(state.active).toBe(true)
    expect(state.failedNodeIds.has('t')).toBe(true)
    expect(state.impactedNodeIds.has('t')).toBe(true)
    expect(state.impactedNodeIds.has('a')).toBe(true)
  })

  it('marks the full downstream transitive closure', () => {
    const def = makeDefinition(
      [
        { id: 't', type: 'manual_trigger' },
        { id: 'a', type: 'http_request' },
        { id: 'b', type: 'transform' },
        { id: 'c', type: 'slack_message' },
        { id: 'd', type: 'gmail_send' },
      ],
      [
        { id: 'e1', source: 't', target: 'a' },
        { id: 'e2', source: 'a', target: 'b' },
        { id: 'e3', source: 'b', target: 'c' },
        { id: 'e4', source: 'b', target: 'd' },
      ],
    )
    // Fail 'a' — should impact a, b, c, d but NOT t (it's upstream).
    useBlastRadiusStore.getState().toggleNode('a', def)
    const state = useBlastRadiusStore.getState()
    expect([...state.impactedNodeIds].sort()).toEqual(['a', 'b', 'c', 'd'])
  })

  it('stops propagation at a human_approval gate', () => {
    const def = makeDefinition(
      [
        { id: 't', type: 'manual_trigger' },
        { id: 'a', type: 'http_request' },
        { id: 'gate', type: 'human_approval' },
        { id: 'b', type: 'slack_message' },
      ],
      [
        { id: 'e1', source: 't', target: 'a' },
        { id: 'e2', source: 'a', target: 'gate' },
        { id: 'e3', source: 'gate', target: 'b' },
      ],
    )
    // Fail 'a' — should impact a and gate (gate absorbs), but NOT b.
    useBlastRadiusStore.getState().toggleNode('a', def)
    const state = useBlastRadiusStore.getState()
    expect(state.impactedNodeIds.has('a')).toBe(true)
    expect(state.impactedNodeIds.has('gate')).toBe(true)
    expect(state.impactedNodeIds.has('b')).toBe(false)
    // The gate is marked resilient.
    expect(state.infoFor('gate').resilience).toBe('compensation')
  })

  it('toggling the same node off deactivates the overlay', () => {
    const def = makeDefinition(
      [{ id: 't', type: 'manual_trigger' }, { id: 'a', type: 'http_request' }],
      [{ id: 'e1', source: 't', target: 'a' }],
    )
    useBlastRadiusStore.getState().toggleNode('t', def)
    expect(useBlastRadiusStore.getState().active).toBe(true)
    useBlastRadiusStore.getState().toggleNode('t', def)
    expect(useBlastRadiusStore.getState().active).toBe(false)
    expect(useBlastRadiusStore.getState().failedNodeIds.size).toBe(0)
  })

  it('infoFor returns all-false when the overlay is inactive', () => {
    const info = useBlastRadiusStore.getState().infoFor('anything')
    expect(info.failed).toBe(false)
    expect(info.impacted).toBe(false)
    expect(info.resilience).toBe('none')
  })

  it('marks a node with maxRetries as retry-resilient but does not stop propagation', () => {
    const def: WorkflowDefinition = {
      nodes: [
        { id: 't', type: 'manual_trigger', position: { x: 0, y: 0 }, data: { label: 't' } },
        { id: 'a', type: 'http_request', position: { x: 0, y: 0 }, data: { label: 'a', maxRetries: 3 } },
        { id: 'b', type: 'slack_message', position: { x: 0, y: 0 }, data: { label: 'b' } },
      ],
      edges: [
        { id: 'e1', source: 't', target: 'a' },
        { id: 'e2', source: 'a', target: 'b' },
      ],
      variables: [],
    }
    useBlastRadiusStore.getState().toggleNode('t', def)
    // a is resilient (retry) but propagation continues to b
    expect(useBlastRadiusStore.getState().infoFor('a').resilience).toBe('retry')
    expect(useBlastRadiusStore.getState().impactedNodeIds.has('b')).toBe(true)
  })
})
