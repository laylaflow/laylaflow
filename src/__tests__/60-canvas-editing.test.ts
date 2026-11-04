import { describe, expect, test } from 'bun:test'
import { autoLayoutWorkflow, cloneCanvasSelection } from '../lib/canvas-editing'
import type { WorkflowDefinition } from '../lib/types'

const workflow = (): WorkflowDefinition => ({
  nodes: [
    { id: 'a', type: 'manual_trigger', position: { x: 400, y: 400 }, data: {} },
    { id: 'b', type: 'transform', position: { x: 10, y: 10 }, data: { value: 1 } },
    { id: 'c', type: 'action', position: { x: 0, y: 0 }, data: {} },
  ],
  edges: [
    { id: 'ab', source: 'a', target: 'b' },
    { id: 'bc', source: 'b', target: 'c' },
  ],
} as WorkflowDefinition)

describe('canvas editing operations', () => {
  test('auto layout places DAG layers in left-to-right order without changing graph identity', () => {
    const before = workflow()
    const result = autoLayoutWorkflow(before)
    const positions = new Map(result.nodes.map(node => [node.id, node.position.x]))
    expect(positions.get('a')).toBeLessThan(positions.get('b')!)
    expect(positions.get('b')).toBeLessThan(positions.get('c')!)
    expect(result.edges).toEqual(before.edges)
    expect(result.nodes.map(node => node.id)).toEqual(before.nodes.map(node => node.id))
    expect(before.nodes[0].position).toEqual({ x: 400, y: 400 })
  })

  test('copy selection duplicates only internal edges and remaps all IDs', () => {
    const result = cloneCanvasSelection(workflow(), ['a', 'b'])
    expect(result.nodes).toHaveLength(2)
    expect(result.edges).toHaveLength(1)
    expect(result.nodes.map(node => node.id)).not.toContain('a')
    expect(result.nodes.map(node => node.id)).not.toContain('b')
    expect(result.edges[0].source).toBe(result.nodes[0].id)
    expect(result.edges[0].target).toBe(result.nodes[1].id)
    expect(result.nodes[0].position).toEqual({ x: 440, y: 440 })
  })

  test('empty and oversized selections are safely bounded', () => {
    expect(cloneCanvasSelection(workflow(), []).nodes).toHaveLength(0)
    expect(cloneCanvasSelection(workflow(), ['missing']).edges).toHaveLength(0)
  })
})
