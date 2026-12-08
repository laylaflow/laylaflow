/**
 * Live alignment while a step is dragged on the canvas: the step snaps so its
 * left, centre or right edge lines up with another step's, and likewise its
 * top, middle or bottom, and the lines it lined up with are returned so the
 * canvas can draw them. Pure maths, so it is tested without a browser.
 */
export interface Rect { x: number; y: number; width: number; height: number }
export interface AlignmentGuide {
  orientation: 'vertical' | 'horizontal'
  /** x of a vertical line, y of a horizontal one (flow coordinates). */
  position: number
  start: number
  end: number
}
export interface AlignmentResult { dx: number; dy: number; guides: AlignmentGuide[] }

export const ALIGN_THRESHOLD_PX = 8
const EPSILON = 0.5

const xs = (r: Rect) => [r.x, r.x + r.width / 2, r.x + r.width]
const ys = (r: Rect) => [r.y, r.y + r.height / 2, r.y + r.height]

function bestOffset(moving: number[], targets: number[], threshold: number): number {
  let best = 0
  let bestAbs = Infinity
  for (const m of moving) for (const t of targets) {
    const d = t - m
    if (Math.abs(d) <= threshold && Math.abs(d) < bestAbs) { best = d; bestAbs = Math.abs(d) }
  }
  return bestAbs === Infinity ? 0 : best
}

/** `threshold` is in flow units (callers divide screen pixels by the zoom). */
export function computeAlignment(moving: Rect, others: readonly Rect[], threshold: number = ALIGN_THRESHOLD_PX): AlignmentResult {
  if (others.length === 0) return { dx: 0, dy: 0, guides: [] }
  const dx = bestOffset(xs(moving), others.flatMap(xs), threshold)
  const dy = bestOffset(ys(moving), others.flatMap(ys), threshold)
  const snapped = { ...moving, x: moving.x + dx, y: moving.y + dy }
  const guides: AlignmentGuide[] = []

  for (const line of xs(snapped)) {
    const matches = others.filter(o => xs(o).some(v => Math.abs(v - line) < EPSILON))
    if (matches.length === 0) continue
    const tops = [snapped.y, ...matches.map(o => o.y)]
    const bottoms = [snapped.y + snapped.height, ...matches.map(o => o.y + o.height)]
    guides.push({ orientation: 'vertical', position: line, start: Math.min(...tops), end: Math.max(...bottoms) })
  }
  for (const line of ys(snapped)) {
    const matches = others.filter(o => ys(o).some(v => Math.abs(v - line) < EPSILON))
    if (matches.length === 0) continue
    const lefts = [snapped.x, ...matches.map(o => o.x)]
    const rights = [snapped.x + snapped.width, ...matches.map(o => o.x + o.width)]
    guides.push({ orientation: 'horizontal', position: line, start: Math.min(...lefts), end: Math.max(...rights) })
  }
  // Keep a single line per position.
  const seen = new Set<string>()
  const unique = guides.filter(g => { const k = `${g.orientation}:${Math.round(g.position * 2)}`; if (seen.has(k)) return false; seen.add(k); return true })
  return { dx, dy, guides: unique }
}
