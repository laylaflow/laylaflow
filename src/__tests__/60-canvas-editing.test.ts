import { describe, expect, test } from 'bun:test'
import { autoLayoutWorkflow, cloneCanvasSelection, createCanvasClipboard, createCanvasHistory, instantiateCanvasClipboard, parseCanvasClipboard, recordCanvasHistory, takeCanvasRedo, takeCanvasUndo, MAX_CANVAS_HISTORY } from '../lib/canvas-editing'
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
  variables: [],
} as WorkflowDefinition)

describe('canvas editing operations', () => {
  test('complex undo and redo restore node data, positions, edges, and workflow metadata', () => {
    const before = workflow()
    const after = structuredClone(before)
    after.variables.push({ id: 'v1', name: 'limit', type: 'number', defaultValue: 7 })
    after.nodes[1].position = { x: 960, y: 640 }
    after.nodes[1].data = { value: 42, nested: { enabled: true, labels: ['alpha', 'beta'] } }
    after.nodes.push({ id: 'd', type: 'delay', position: { x: 900, y: 900 }, data: { seconds: 12 } } as WorkflowDefinition['nodes'][number])
    after.edges.push({ id: 'cd', source: 'c', target: 'd', sourceHandle: 'success', data: { label: 'continue' } } as WorkflowDefinition['edges'][number])

    const history = createCanvasHistory()
    recordCanvasHistory(history, before)
    const undone = takeCanvasUndo(history, after)
    expect(undone).toEqual(before)
    expect(history.undo).toHaveLength(0)
    expect(history.redo).toHaveLength(1)

    const redone = takeCanvasRedo(history, undone!)
    expect(redone).toEqual(after)
    expect(history.undo).toHaveLength(1)
    expect(history.redo).toHaveLength(0)
  })

  test('new edits clear redo and history remains bounded', () => {
    const history = createCanvasHistory()
    const first = workflow()
    for (let index = 0; index < MAX_CANVAS_HISTORY + 5; index += 1) {
      const snapshot = structuredClone(first)
      snapshot.nodes[0].data = { revision: index }
      recordCanvasHistory(history, snapshot)
    }
    expect(history.undo).toHaveLength(MAX_CANVAS_HISTORY)
    const current = structuredClone(first)
    expect(takeCanvasUndo(history, current)).not.toBeNull()
    recordCanvasHistory(history, first)
    expect(history.redo).toHaveLength(0)
  })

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

  test('auto layout keeps cyclic and disconnected graph structure intact', () => {
    const before = workflow()
    before.nodes.push({ id: 'cycle', type: 'transform', position: { x: 80, y: 900 }, data: { nested: { keep: true } } } as WorkflowDefinition['nodes'][number])
    before.edges.push(
      { id: 'cycle-a', source: 'cycle', target: 'a', sourceHandle: 'out', targetHandle: 'in' } as WorkflowDefinition['edges'][number],
      { id: 'a-cycle', source: 'a', target: 'cycle', sourceHandle: 'loop', targetHandle: 'back' } as WorkflowDefinition['edges'][number],
    )
    const result = autoLayoutWorkflow(before)
    expect(result.nodes.map(node => node.id)).toEqual(before.nodes.map(node => node.id))
    expect(result.nodes.map(node => node.data)).toEqual(before.nodes.map(node => node.data))
    expect(result.edges).toEqual(before.edges)
    expect(result.variables).toEqual(before.variables)
    expect(result.nodes.find(node => node.id === 'cycle')?.position).not.toEqual(before.nodes.find(node => node.id === 'cycle')?.position)
    expect(before.nodes.find(node => node.id === 'cycle')?.position).toEqual({ x: 80, y: 900 })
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

  test('bounded clipboard selection never retains edges to nodes omitted by the 100-node cap', () => {
    const definition = workflow()
    definition.nodes = Array.from({ length: 101 }, (_, index) => ({
      id: `node-${index}`, type: 'transform', position: { x: index, y: index }, data: { index },
    })) as WorkflowDefinition['nodes']
    definition.edges = [
      { id: 'inside', source: 'node-0', target: 'node-1' },
      { id: 'dangling', source: 'node-99', target: 'node-100' },
    ] as WorkflowDefinition['edges']
    const clipboard = createCanvasClipboard(definition, definition.nodes.map(node => node.id))
    expect(clipboard.nodes).toHaveLength(100)
    expect(clipboard.edges.map(edge => edge.id)).toEqual(['inside'])
    expect(clipboard.edges.every(edge => clipboard.nodes.some(node => node.id === edge.source)
      && clipboard.nodes.some(node => node.id === edge.target))).toBe(true)
    expect(clipboard.nodes[99].data).toEqual({ index: 99 })
  })

  test('clipboard parsing rejects malformed, oversized, duplicate and dangling graph payloads', () => {
    expect(parseCanvasClipboard('{')).toBeNull()
    expect(parseCanvasClipboard(JSON.stringify({ nodes: [], edges: [] }))).toBeNull()
    expect(parseCanvasClipboard(JSON.stringify({ nodes: Array.from({ length: 101 }, (_, i) => ({ id: String(i) })), edges: [] }))).toBeNull()
    const invalid = { nodes: [{ id: 'a', type: 'action', position: { x: 1, y: 2 }, data: {} }], edges: [{ id: 'e', source: 'a', target: 'missing' }] }
    expect(parseCanvasClipboard(JSON.stringify(invalid))).toBeNull()
  })

  test('clipboard payloads round-trip internal graph edges and regenerate node and edge IDs', () => {
    const original = { nodes: workflow().nodes.slice(0, 2), edges: workflow().edges.slice(0, 1) }
    const parsed = parseCanvasClipboard(JSON.stringify(original))
    expect(parsed).not.toBeNull()
    const pasted = instantiateCanvasClipboard(parsed!, { x: 48, y: 48 }, (() => {
      let index = 0
      return () => `fresh-${++index}`
    })())
    expect(pasted.nodes.map(node => node.id)).toEqual(['node-fresh-1', 'node-fresh-2'])
    expect(pasted.edges[0].id).toBe('e-fresh-3')
    expect(pasted.edges[0].source).toBe(pasted.nodes[0].id)
    expect(pasted.edges[0].target).toBe(pasted.nodes[1].id)
    expect(pasted.nodes[0].position).toEqual({ x: 448, y: 448 })
    expect(pasted.nodes[0].data).toEqual(original.nodes[0].data)
  })

  test('clipboard remaps only edges whose endpoints were copied', () => {
    const copied = { nodes: workflow().nodes.slice(0, 2), edges: [...workflow().edges, { id: 'external', source: 'a', target: 'c' }] }
    const pasted = instantiateCanvasClipboard(copied, { x: 1, y: 1 }, (() => {
      let index = 0
      return () => `id-${++index}`
    })())
    expect(pasted.edges).toHaveLength(1)
    expect(pasted.edges[0].source).toBe(pasted.nodes[0].id)
    expect(pasted.edges[0].target).toBe(pasted.nodes[1].id)
  })

})
