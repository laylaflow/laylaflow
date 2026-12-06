import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'

const nodes = readFileSync('src/components/canvas/custom-nodes.tsx', 'utf8')
const editor = readFileSync('src/components/canvas/canvas-editor.tsx', 'utf8')

describe('cards never grow when zoomed out', () => {
  test('no zoom-based enlargement of the step cards', () => {
    expect(nodes).not.toContain('zoomBoostFor')
    expect(nodes).not.toContain('useStore(')
  })
})

describe('fit to screen', () => {
  test('big workflows can zoom out far enough to fit', () => {
    expect(editor).toContain('fitViewOptions={{ padding: 0.18, maxZoom: 1, minZoom: 0.05 }}')
    expect(editor).toContain('minZoom={0.05}')
  })
  test('the view re-fits when the canvas area is resized, until the person moves the view themselves', () => {
    expect(editor).toContain('new ResizeObserver')
    expect(editor).toContain('if (viewMovedByUser.current) return')
    expect(editor).toContain('onMoveStart={event => { if (event) viewMovedByUser.current = true }}')
    expect(editor).toContain('viewMovedByUser.current = false; void fitView')
  })
})
