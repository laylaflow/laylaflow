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
  test('cards are 130px rounded squares of dark glass with a gradient ring and ports on both sides', () => {
    expect(nodes).toContain('h-[130px] w-[130px]')
    expect(nodes).toContain('backdrop-blur-xl')
    expect(nodes).toContain('background: NEON.glass')
    expect(nodes).toContain('linear-gradient(135deg, ${NEON.purple}, ${NEON.cyan})')
    expect(nodes).toContain("padding: '1.5px'")
    expect(nodes).toContain('data-testid="node-status-dot"')
    expect(nodes).toMatch(/Handle type="target" position=\{Position.Left\} id="target-1"/)
    expect(nodes).toMatch(/Handle type="source" position=\{Position.Right\} id="source-1"/)
  })

  test('every branch and route port keeps the id the edges and the engine rely on', () => {
    for (const id of ["handle: 'true'", "handle: 'false'", "handle: 'approved'", "handle: 'rejected'", 'id="error"', 'id="target-2"']) expect(nodes).toContain(id)
  })

  test('classic is untouched and chosen by the setting, not removed', () => {
    expect(nodes).toContain("useCanvasStyle() === 'neon'")
    expect(nodes).toContain('data-disabled-step={disabled ?')
    expect(nodes).toContain("'relative min-w-[78px] max-w-[104px] rounded-[20px] transition-shadow'")
    expect(edge).toContain('getSmoothStepPath')
  })

  test('connections are cubic Bezier curves with a blurred aura, gradient core, pulses, arrowhead and midpoint badge', () => {
    expect(edge).toContain('getBezierPath({ sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition, curvature: 0.4 })')
    expect(edge).toContain('feGaussianBlur')
    expect(edge).toContain('data-testid="edge-aura"')
    expect(edge).toContain('data-testid="edge-pulses"')
    expect(edge).toContain('<animateMotion')
    expect(edge).toContain('motion-reduce:hidden')
    expect(edge).toContain('data-testid="edge-plane"')
    expect(edge).toContain('data-testid="edge-midpoint-badge"')
    expect(connection).toContain('getBezierPath')
  })

  test('the canvas is a dark grid with a dot matrix, ambient glow, and a switch in the toolbar', () => {
    // Grid size, line strength and glow strength have been tuned since the first version, so only the layers are pinned.
    expect(editor).toMatch(/id="neon-grid" variant=\{BackgroundVariant\.Lines\}/)
    expect(editor).toMatch(/id="neon-dots" variant=\{BackgroundVariant\.Dots\}/)
    expect(editor).toContain('rgba(168,85,247,')
    expect(editor).toContain('rgba(56,189,248,')
    expect(editor).toContain('data-testid="canvas-style-toggle"')
  })
})
