import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { computeAlignment, type Rect } from '@/lib/canvas-alignment'

const box = (x: number, y: number, w = 200, h = 80): Rect => ({ x, y, width: w, height: h })

describe('computeAlignment', () => {
  test('nothing to align with means no change and no lines', () => {
    expect(computeAlignment(box(10, 10), [])).toEqual({ dx: 0, dy: 0, guides: [] })
  })
  test('snaps the left edge to another step within the threshold and draws a vertical line', () => {
    const r = computeAlignment(box(305, 400), [box(300, 100)])
    expect(r.dx).toBe(-5)
    expect(r.dy).toBe(0)
    const g = r.guides.find(x => x.orientation === 'vertical' && x.position === 300)!
    expect(g.start).toBe(100)
    expect(g.end).toBe(480)
  })
  test('snaps the row (tops) so steps sit level', () => {
    const r = computeAlignment(box(700, 104), [box(300, 100)])
    expect(r.dy).toBe(-4)
    expect(r.guides.some(g => g.orientation === 'horizontal' && g.position === 100)).toBe(true)
  })
  test('centres line up too', () => {
    const r = computeAlignment(box(403, 300, 100, 80), [box(300, 100, 300, 80)])
    // moving centre 453 -> target centre 450
    expect(r.dx).toBe(-3)
  })
  test('too far away does nothing', () => {
    const r = computeAlignment(box(320, 400), [box(300, 100)])
    expect(r.dx).toBe(0)
    expect(r.guides.filter(g => g.orientation === 'vertical')).toEqual([])
  })
  test('the closest edge wins and the threshold scales with zoom', () => {
    expect(computeAlignment(box(306, 400), [box(300, 100), box(304, 100)]).dx).toBe(-2)
    expect(computeAlignment(box(310, 400), [box(300, 100)], 4).dx).toBe(0)
    expect(computeAlignment(box(310, 400), [box(300, 100)], 16).dx).toBe(-10)
  })
})

describe('canvas wiring', () => {
  const src = readFileSync('src/components/canvas/canvas-editor.tsx', 'utf8')
  test('a single dragged step is snapped through onNodesChange and guides are cleared on drop', () => {
    expect(src).toContain("from '@/lib/canvas-alignment'")
    expect(src).toContain('onNodesChange={handleNodesChange}')
    expect(src).toContain('computeAlignment(')
    expect(src).toContain('setAlignGuides([])')
    expect(src).toContain('<AlignmentGuides')
  })
  test('the drop saves the aligned position, not the raw drag event position', () => {
    expect(src).toContain('positions.set(node.id, nodesRef.current.find(n => n.id === node.id)?.position ?? node.position)')
  })
})
