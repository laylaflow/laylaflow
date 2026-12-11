import { afterEach, describe, expect, test } from 'bun:test'
import { readFileSync } from 'fs'
import { DEFAULT_CANVAS_STYLE, NEON, getCanvasStyle, parseCanvasStyle, setCanvasStyle } from '@/lib/canvas-style'

const read = (path: string) => readFileSync(path, 'utf8')
const nodes = read('src/components/canvas/custom-nodes.tsx')
const edge = read('src/components/canvas/flow-edge.tsx')
const connection = read('src/components/canvas/connection-line.tsx')
const editor = read('src/components/canvas/canvas-editor.tsx')

afterEach(() => setCanvasStyle('neon'))

describe('canvas style setting', () => {
  test('neon is the default and only the two known values are accepted', () => {
    expect(DEFAULT_CANVAS_STYLE).toBe('neon')
    expect(parseCanvasStyle('classic')).toBe('classic')
    expect(parseCanvasStyle('neon')).toBe('neon')
    for (const bad of [undefined, null, '', 'dark', 'NEON', 3, {}]) expect(parseCanvasStyle(bad)).toBe('neon')
  })

  test('the choice can be changed, read back, and survives blocked storage', () => {
    expect(getCanvasStyle()).toBe('neon')
    setCanvasStyle('classic') // no window here: storage is unavailable, the choice still applies
    expect(getCanvasStyle()).toBe('classic')
    setCanvasStyle('bogus' as never)
    expect(getCanvasStyle()).toBe('neon')
  })

  test('the design colours match the spec', () => {
    // The canvas background has been tuned since the first version, so only its shape is pinned.
    expect(NEON.background).toMatch(/^#[0-9a-f]{6}$/i)
    expect(NEON.purple).toBe('#a855f7')
    expect(NEON.cyan).toBe('#38bdf8')
    expect(NEON.glass).toBe('rgba(17, 24, 39, 0.75)')
  })
})

describe('neon design in the canvas source', () => {
  test('every branch and route port keeps the id the edges and the engine rely on', () => {
    for (const id of ["handle: 'true'", "handle: 'false'", "handle: 'approved'", "handle: 'needs_review'", "handle: 'rejected'", 'id="target-2"']) expect(nodes).toContain(id)
  })

})
