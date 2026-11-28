/**
 * Upstream closure — the checkpoint set a "run from this step" replay must
 * carry. Pure graph tests: reverse reachability, self-loops, dangling edges,
 * disconnected branches, and the chosen node's exclusion.
 */

import { describe, it, expect } from 'bun:test'
import { computeUpstreamNodeIds, definitionHasNode } from '@/services/upstream-closure'
import type { WorkflowDefinition } from '@/lib/types'

function def(edges: Array<[string, string]>, nodes: string[] = []): WorkflowDefinition {
  return {
    nodes: nodes.map(id => ({ id, type: 'action' as const, position: { x: 0, y: 0 }, data: { label: id } })) as WorkflowDefinition['nodes'],
    edges: edges.map(([source, target], i) => ({ id: `e${i}`, source, target })),
    variables: [],
  }
}

describe('computeUpstreamNodeIds', () => {
  it('returns the direct feeder of a node', () => {
    const result = computeUpstreamNodeIds(def([['a', 'b']], ['a', 'b']), 'b')
    expect(result).toEqual(['a'])
  })

  it('returns the full transitive chain, furthest first-walk order', () => {
    const result = computeUpstreamNodeIds(def([['a', 'b'], ['b', 'c'], ['c', 'd']]), 'd')
    expect(result.sort()).toEqual(['a', 'b', 'c'])
  })

  it('excludes the chosen node itself', () => {
    const result = computeUpstreamNodeIds(def([['a', 'a']]), 'a')
    expect(result).toEqual([])
  })

  it('never loops forever on a cycle', () => {
    const result = computeUpstreamNodeIds(def([['a', 'b'], ['b', 'a'], ['b', 'c']]), 'c')
    expect(result.sort()).toEqual(['a', 'b'])
  })

  it('follows edges to ids that are not declared nodes (harmless: checkpoint copying only matches recorded rows)', () => {
    const result = computeUpstreamNodeIds(def([['a', 'ghost'], ['ghost', 'b']]), 'b')
    expect(result.sort()).toEqual(['a', 'ghost'])
  })

  it('merges parallel branches', () => {
    const result = computeUpstreamNodeIds(def([['a', 'm'], ['b', 'm'], ['m', 'z']]), 'z')
    expect(result.sort()).toEqual(['a', 'b', 'm'])
  })

  it('excludes disconnected islands and parallel branches', () => {
    // x -> y is a separate island; z is not fed by it.
    const result = computeUpstreamNodeIds(def([['x', 'y'], ['z', 'end']]), 'end')
    expect(result).toEqual(['z'])
  })

  it('returns empty for a node with no feeders (trigger)', () => {
    expect(computeUpstreamNodeIds(def([['t', 'a']]), 't')).toEqual([])
  })

  it('returns empty for a malformed definition', () => {
    expect(computeUpstreamNodeIds({ nodes: [], edges: undefined as unknown as [], variables: [] }, 'a')).toEqual([])
  })
})

describe('definitionHasNode', () => {
  it('finds an existing node', () => {
    expect(definitionHasNode(def([], ['a', 'b']), 'b')).toBe(true)
  })

  it('rejects an unknown node', () => {
    expect(definitionHasNode(def([], ['a']), 'nope')).toBe(false)
  })

  it('rejects a malformed definition', () => {
    expect(definitionHasNode(undefined as unknown as WorkflowDefinition, 'a')).toBe(false)
  })
})
