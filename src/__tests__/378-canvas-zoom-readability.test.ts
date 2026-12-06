import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'

// custom-nodes imports React; the helper is pure so it is read from source instead of imported.
const nodes = readFileSync('src/components/canvas/custom-nodes.tsx', 'utf8')
const editor = readFileSync('src/components/canvas/canvas-editor.tsx', 'utf8')
const boost = new Function(`${nodes.slice(nodes.indexOf('export function zoomBoostFor'), nodes.indexOf('function BaseCustomNode')).replace('export function', 'function').replace('(zoom: number): number', '(zoom)')}; return zoomBoostFor`)() as (z: number) => number

describe('names stay readable when zoomed out', () => {
  test('normal zoom is untouched and low zoom grows text up to 1.6x', () => {
    expect(boost(1)).toBe(1)
    expect(boost(0.8)).toBe(1)
    expect(boost(0.5)).toBe(1.6)
    expect(boost(0.6)).toBe(1.3)
    expect(boost(0.1)).toBe(1.6)
    expect(boost(Number.NaN)).toBe(1)
  })
  test('the card applies the boost to its text and width, only when above 1', () => {
    expect(nodes).toContain('useStore(state => zoomBoostFor(state.transform[2]))')
    expect(nodes).toContain('boost > 1 ? { maxWidth: Math.round(104 * boost)')
    expect(nodes).toContain('fontSize: `${(10.5 * boost).toFixed(1)}px`')
  })
})

describe('fit to screen', () => {
  test('big workflows can zoom out far enough to fit', () => {
    expect(editor).toContain('fitViewOptions={{ padding: 0.18, maxZoom: 1, minZoom: 0.1 }}')
    expect(editor).toContain('minZoom={0.1}')
  })
  test('the view re-fits when the canvas area is resized, until the person moves the view themselves', () => {
    expect(editor).toContain('new ResizeObserver')
    expect(editor).toContain('if (viewMovedByUser.current) return')
    expect(editor).toContain('onMoveStart={event => { if (event) viewMovedByUser.current = true }}')
    expect(editor).toContain('viewMovedByUser.current = false; void fitView')
  })
})
