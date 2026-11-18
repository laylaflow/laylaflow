/** Moving a connector end to another step, and the "pick the next step" menu after dropping a connector on empty canvas. */
import { describe, expect, test } from 'bun:test'
import { offersNextStepOnDrop, reconnectedEdge } from '@/lib/canvas-graph'
import { useAppStore } from '@/lib/store'
import type { WorkflowDefinition } from '@/lib/types'

const node = (id: string, type: string, data: Record<string, unknown> = {}) => ({ id, type, position: { x: 0, y: 0 }, data: { label: id, ...data } }) as WorkflowDefinition['nodes'][number]
const def = (): WorkflowDefinition => ({
  nodes: [node('t', 'manual_trigger'), node('a', 'set_variable'), node('b', 'set_variable'), node('c', 'set_variable'), node('ai', 'ai_agent'), node('model', 'chat_model'), node('cond', 'condition')],
  edges: [
    { id: 'e1', source: 't', target: 'a', label: 'first' },
    { id: 'e2', source: 'a', target: 'b' },
    { id: 'e3', source: 'b', target: 'c' },
    { id: 'p1', source: 'model', target: 'ai', sourceHandle: 'attach', targetHandle: 'model' },
  ],
  variables: [],
})

describe('moving a connector end', () => {
  test('moves the target to another step and keeps the id and label', () => {
    const r = reconnectedEdge(def(), 'e1', { source: 't', target: 'c', sourceHandle: null, targetHandle: 'target-1' })
    expect('edge' in r && r.edge).toMatchObject({ id: 'e1', source: 't', target: 'c', label: 'first', targetHandle: 'target-1' })
  })
  test('moves the source end too', () => {
    const r = reconnectedEdge(def(), 'e3', { source: 'a', target: 'c', sourceHandle: 'source-1', targetHandle: 'target-1' })
    expect('edge' in r && r.edge.source).toBe('a')
  })
  test('putting it back where it was is allowed (it does not clash with itself)', () => {
    expect('edge' in reconnectedEdge(def(), 'e2', { source: 'a', target: 'b', sourceHandle: null, targetHandle: null })).toBe(true)
  })
  test('refuses a loop, a self-connection, a trigger as target, and a duplicate', () => {
    const d = def()
    expect(reconnectedEdge(d, 'e2', { source: 'a', target: 't' })).toHaveProperty('reason')
    expect(reconnectedEdge(d, 'e3', { source: 'b', target: 'b' })).toHaveProperty('reason')
    expect(reconnectedEdge(d, 'e1', { source: 'c', target: 'a' })).toHaveProperty('reason')
    d.edges.push({ id: 'e4', source: 't', target: 'c' })
    expect(reconnectedEdge(d, 'e1', { source: 't', target: 'c' })).toHaveProperty('reason')
  })
  test('a refused move says why and the original connection stays in the definition', () => {
    const d = def()
    const r = reconnectedEdge(d, 'e2', { source: 'a', target: 't' })
    expect('reason' in r && r.reason.length).toBeGreaterThan(5)
    expect(d.edges.find(e => e.id === 'e2')).toMatchObject({ source: 'a', target: 'b' })
  })
  test('a plug-in connector can only move to a matching port', () => {
    const d = def()
    expect(reconnectedEdge(d, 'p1', { source: 'model', target: 'ai', sourceHandle: 'attach', targetHandle: 'memory' })).toHaveProperty('reason')
    expect(reconnectedEdge(d, 'p1', { source: 'model', target: 'a', sourceHandle: 'attach', targetHandle: 'model' })).toHaveProperty('reason')
  })
  test('an unknown edge is refused', () => {
    expect(reconnectedEdge(def(), 'nope', { source: 'a', target: 'b' })).toHaveProperty('reason')
  })
  test('the store swaps the edge in place and marks the workflow changed', () => {
    useAppStore.setState({ workflowDefinition: def(), isDirty: false })
    const r = reconnectedEdge(useAppStore.getState().workflowDefinition, 'e1', { source: 't', target: 'c' })
    if ('edge' in r) useAppStore.getState().replaceEdge('e1', r.edge)
    const edges = useAppStore.getState().workflowDefinition.edges
    expect(edges.map(e => e.id)).toEqual(['e1', 'e2', 'e3', 'p1'])
    expect(edges[0].target).toBe('c')
    expect(useAppStore.getState().isDirty).toBe(true)
  })
})

describe('dropping a connector on empty canvas', () => {
  const base = { isValid: null, toNode: null, fromNode: { type: 'set_variable' }, fromHandle: { type: 'source', id: 'source-1' } }
  test('offers the menu for an output port dropped on nothing', () => {
    expect(offersNextStepOnDrop(base)).toBe(true)
    expect(offersNextStepOnDrop({ ...base, isValid: false })).toBe(true)
    expect(offersNextStepOnDrop({ ...base, fromHandle: { type: 'source', id: 'true' } })).toBe(true)
  })
  test('does not when the drop made a connection or landed on a step', () => {
    expect(offersNextStepOnDrop({ ...base, isValid: true, toNode: { id: 'x' } })).toBe(false)
    expect(offersNextStepOnDrop({ ...base, toNode: { id: 'x' } })).toBe(false)
  })
  test('does not for an input port, a plug-in, or a missing handle', () => {
    expect(offersNextStepOnDrop({ ...base, fromHandle: { type: 'target', id: 'target-1' } })).toBe(false)
    expect(offersNextStepOnDrop({ ...base, fromNode: { type: 'chat_model' } })).toBe(false)
    expect(offersNextStepOnDrop({ ...base, fromHandle: { type: 'source', id: null } })).toBe(false)
    expect(offersNextStepOnDrop({ ...base, fromNode: null })).toBe(false)
  })
})
