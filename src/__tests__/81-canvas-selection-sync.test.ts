import fs from 'node:fs'
import { describe, expect, it } from 'bun:test'
import { CANVAS_NODE_FOOTPRINT, findFreeNodePosition, isTriggerNodeType, preserveFlowNodeState, propertyPanelNodeId } from '@/lib/canvas-graph'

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

describe('findFreeNodePosition', () => {
  it('an empty canvas keeps the desired spot', () => {
    expect(findFreeNodePosition([], { x: 40, y: 50 })).toEqual({ x: 40, y: 50 })
  })
  it('a spot that would cover a node moves to the nearest clear spot', () => {
    const nodes = [{ position: { x: 40, y: 50 } }]
    expect(findFreeNodePosition(nodes, { x: 40, y: 50 })).toEqual({ x: 40, y: 50 + CANVAS_NODE_FOOTPRINT.height })
    const crowded = [{ position: { x: 40, y: 50 } }, { position: { x: 40 + CANVAS_NODE_FOOTPRINT.width, y: 50 } }]
    const spot = findFreeNodePosition(crowded, { x: 40, y: 50 })
    expect(crowded.some(node => Math.abs(node.position.x - spot.x) < CANVAS_NODE_FOOTPRINT.width && Math.abs(node.position.y - spot.y) < CANVAS_NODE_FOOTPRINT.height)).toBe(false)
    expect(Math.abs(spot.x - 40) + Math.abs(spot.y - 50)).toBeLessThanOrEqual(CANVAS_NODE_FOOTPRINT.width + CANVAS_NODE_FOOTPRINT.height)
  })
  it('a node far away does not move the spot', () => {
    expect(findFreeNodePosition([{ position: { x: 2000, y: 2000 } }], { x: 40, y: 50 })).toEqual({ x: 40, y: 50 })
  })
  it('a fully crowded area still returns a position instead of looping', () => {
    const full = Array.from({ length: 81 }, (_, i) => ({ position: { x: 40 + ((i % 9) - 4) * CANVAS_NODE_FOOTPRINT.width, y: 50 + (Math.floor(i / 9) - 4) * CANVAS_NODE_FOOTPRINT.height } }))
    expect(findFreeNodePosition(full, { x: 40, y: 50 })).toEqual({ x: 40, y: 50 })
  })
})

describe('quick-add connecting', () => {
  it('only triggers lack an input port, matching the connection rules', () => {
    for (const type of ['trigger', 'webhook_trigger', 'manual_trigger']) expect(isTriggerNodeType(type)).toBe(true)
    for (const type of ['http_request', 'condition', 'delay', 'ai_completion']) expect(isTriggerNodeType(type)).toBe(false)
  })
  it('the editor validates live while dragging, uses the custom line, and wires the + button', () => {
    const editor = fs.readFileSync('src/components/canvas/canvas-editor.tsx', 'utf8')
    expect(editor).toContain('isValidConnection={isValidConnection}')
    expect(editor).toContain('connectionLineComponent={CanvasConnectionLine}')
    expect(editor).toContain('addEdge,\n    removeEdge,\n    addNode,')
    const nodes = fs.readFileSync('src/components/canvas/custom-nodes.tsx', 'utf8')
    expect(nodes).toContain('!isTriggerNodeType(type) && <Handle')
    expect(nodes).toContain('useNodeConnections({ id: nodeId, handleType')
  })
  it('connections use the LaylaFlow gradient edge with hover insert and remove', () => {
    const editor = fs.readFileSync('src/components/canvas/canvas-editor.tsx', 'utf8')
    expect(editor).toContain("type: 'flow'")
    expect(editor).toContain('edgeTypes={flowEdgeTypes}')
    expect(editor).toContain('INSERT_ON_EDGE_EVENT')
    const edge = fs.readFileSync('src/components/canvas/flow-edge.tsx', 'utf8')
    expect(edge).toContain('linearGradient')
    expect(edge).toContain('data-testid="edge-insert"')
    expect(edge).toContain('data-testid="edge-remove"')
    expect(edge).toContain('useAppStore.getState().removeEdge(id)')
  })
  it('lines stay thin, fit-to-view never zooms past 100%, and touch screens pan with one finger', () => {
    const edge = fs.readFileSync('src/components/canvas/flow-edge.tsx', 'utf8')
    expect(edge).toContain("strokeWidth: isErrorEdge ? 2 : active || flowing ? 2 : completed ? 2 : 1.5")
    const editor = fs.readFileSync('src/components/canvas/canvas-editor.tsx', 'utf8')
    expect(editor).toContain('maxZoom: 1')
    // Dragging the empty background moves the whole workflow; Shift+drag box-selects.
    expect(editor).toMatch(/\n\s+panOnDrag\n/)
    expect(editor).toContain('selectionOnDrag={false}')
    expect(editor).toContain('selectionKeyCode="Shift"')
    expect(fs.readFileSync('src/components/canvas/templates-launcher.tsx', 'utf8')).toContain('top-12 left-1/2')
  })
  it('phone layout uses sheets and the top bar never falls back to native browser dialogs', () => {
    const editor = fs.readFileSync('src/components/canvas/canvas-editor.tsx', 'utf8')
    expect(editor).toContain('useIsMobile()')
    expect(editor).toContain('side="bottom"')
    expect(editor).toContain('<MobileToolsMenu')
    expect(editor).not.toMatch(/window\.(alert|prompt|confirm)\(/)
    expect(editor).toContain('setRestoreVersion(version.version)')
  })
})
