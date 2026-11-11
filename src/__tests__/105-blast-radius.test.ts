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

  it('does not stop at a human_approval node: the engine fails the whole run', () => {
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
    useBlastRadiusStore.getState().toggleNode('a', def)
    const state = useBlastRadiusStore.getState()
    expect([...state.impactedNodeIds].sort()).toEqual(['a', 'b', 'gate'])
    expect(state.infoFor('gate').resilience).toBe('none')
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

  it('reports the retries the engine will attempt on the failed node, default 3 and capped at 3', () => {
    const node = (id: string, data: Record<string, unknown> = {}) => ({ id, type: 'http_request' as const, position: { x: 0, y: 0 }, data: { label: id, ...data } })
    const def: WorkflowDefinition = {
      nodes: [node('a'), node('b', { maxRetries: 1 }), node('c', { maxRetries: 0 }), node('d', { maxRetries: 9 }), node('e', { max_retries: 2 })],
      edges: [{ id: 'e1', source: 'a', target: 'b' }],
      variables: [],
    }
    const store = useBlastRadiusStore.getState()
    for (const id of ['a', 'b', 'c', 'd', 'e']) store.toggleNode(id, def)
    const info = useBlastRadiusStore.getState()
    expect([info.infoFor('a').retries, info.infoFor('b').retries, info.infoFor('c').retries, info.infoFor('d').retries, info.infoFor('e').retries]).toEqual([3, 1, 0, 3, 2])
    expect(info.infoFor('c').resilience).toBe('none')
    expect(info.infoFor('b').resilience).toBe('retry')
  })

  it('a retry setting on a downstream node does not absorb an upstream failure', () => {
    const def: WorkflowDefinition = {
      nodes: [
        { id: 't', type: 'manual_trigger', position: { x: 0, y: 0 }, data: { label: 't' } },
        { id: 'a', type: 'http_request', position: { x: 0, y: 0 }, data: { label: 'a', maxRetries: 3 } },
      ],
      edges: [{ id: 'e1', source: 't', target: 'a' }],
      variables: [],
    }
    useBlastRadiusStore.getState().toggleNode('t', def)
    expect(useBlastRadiusStore.getState().infoFor('a').resilience).toBe('none')
    expect(useBlastRadiusStore.getState().impactedNodeIds.has('a')).toBe(true)
  })

  it('refresh recomputes after edits and drops failed nodes that were deleted', () => {
    const def = makeDefinition(
      [{ id: 't', type: 'manual_trigger' }, { id: 'a', type: 'http_request' }, { id: 'b', type: 'slack_message' }],
      [{ id: 'e1', source: 't', target: 'a' }],
    )
    useBlastRadiusStore.getState().toggleNode('t', def)
    expect(useBlastRadiusStore.getState().impactedNodeIds.has('b')).toBe(false)
    const edited = { ...def, edges: [...def.edges, { id: 'e2', source: 'a', target: 'b' }] }
    useBlastRadiusStore.getState().refresh(edited)
    expect(useBlastRadiusStore.getState().impactedNodeIds.has('b')).toBe(true)
    useBlastRadiusStore.getState().refresh({ ...edited, nodes: edited.nodes.filter(n => n.id !== 't') })
    expect(useBlastRadiusStore.getState().active).toBe(false)
  })
})
