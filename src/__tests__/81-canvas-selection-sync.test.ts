import { describe, expect, it } from 'bun:test'
import { preserveFlowNodeState, propertyPanelNodeId } from '@/lib/canvas-graph'

type TestNode = {
  id: string
  position: { x: number; y: number }
  data: Record<string, unknown>
  selected?: boolean
  measured?: { width?: number; height?: number }
  width?: number
  height?: number
}

const node = (id: string, extra: Partial<TestNode> = {}): TestNode => ({ id, position: { x: 0, y: 0 }, data: {}, ...extra })

describe('preserveFlowNodeState', () => {
  it('keeps the selection of every surviving node when positions change (drag stop)', () => {
    const current = [node('a', { selected: true }), node('b', { selected: true }), node('c')]
    const fromStore = [
      node('a', { position: { x: 40, y: 40 } }),
      node('b', { position: { x: 90, y: 40 } }),
      node('c'),
    ]
    const merged = preserveFlowNodeState(current, fromStore)
    expect(merged.map(n => n.selected)).toEqual([true, true, undefined])
    expect(merged[0].position).toEqual({ x: 40, y: 40 })
    expect(merged[1].position).toEqual({ x: 90, y: 40 })
  })

  it('keeps the selection while node data is edited, and takes the new data from the store', () => {
    const current = [node('a', { selected: true, data: { label: 'old' } })]
    const merged = preserveFlowNodeState(current, [node('a', { data: { label: 'new' } })])
    expect(merged[0].selected).toBe(true)
    expect(merged[0].data).toEqual({ label: 'new' })
  })

  it('keeps measured size so nodes are not re-measured on every store change', () => {
    const current = [node('a', { measured: { width: 220, height: 64 }, width: 220, height: 64 })]
    const merged = preserveFlowNodeState(current, [node('a')])
    expect(merged[0].measured).toEqual({ width: 220, height: 64 })
    expect(merged[0].width).toBe(220)
    expect(merged[0].height).toBe(64)
  })

  it('does not carry deselection back to selected, and does not invent a selection', () => {
    const merged = preserveFlowNodeState([node('a', { selected: false }), node('b')], [node('a'), node('b')])
    expect(merged[0].selected).toBe(false)
    expect(merged[1].selected).toBeUndefined()
  })

  it('returns new nodes (for example a node added from the palette) exactly as given', () => {
    const added = node('new', { selected: true })
    const merged = preserveFlowNodeState([node('a', { selected: true })], [node('a'), added])
    expect(merged[1]).toBe(added)
    expect(merged[0].selected).toBe(true)
  })

  it('drops nodes that no longer exist in the store and keeps the store order', () => {
    const merged = preserveFlowNodeState([node('a', { selected: true }), node('b', { selected: true })], [node('b')])
    expect(merged.map(n => n.id)).toEqual(['b'])
    expect(merged[0].selected).toBe(true)
  })

  it('does not mutate its inputs', () => {
    const current = [node('a', { selected: true })]
    const next = [node('a')]
    preserveFlowNodeState(current, next)
    expect(next[0].selected).toBeUndefined()
    expect(current[0].selected).toBe(true)
  })
})

describe('propertyPanelNodeId', () => {
  it('opens the panel for exactly one selected node', () => {
    expect(propertyPanelNodeId(['a'])).toBe('a')
  })

  it('closes the panel when nothing or several nodes are selected', () => {
    expect(propertyPanelNodeId([])).toBeNull()
    expect(propertyPanelNodeId(['a', 'b'])).toBeNull()
  })
})
