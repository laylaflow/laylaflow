import { useViewportStore, type Node } from '@xyflow/react'

export interface ScreenBox { left: number; top: number; width: number; height: number }

/**
 * Projects flow coordinates into the canvas container's own pixel space.
 * Reads the viewport transform from the flow store, so it re-renders on every
 * pan and zoom with no DOM observers. Overlays that are siblings of the flow
 * element and absolutely positioned inside the same container use this.
 */
export function useFlowProjector() {
  const [tx, ty, zoom] = useViewportStore(s => s.transform)
  return {
    zoom,
    point: (x: number, y: number) => ({ x: x * zoom + tx, y: y * zoom + ty }),
    /** A node's rectangle in container pixels. Sizes come from the measured node, scaled by zoom. */
    box: (node: Pick<Node, 'position' | 'measured' | 'width' | 'height'>, fallback = { width: 180, height: 60 }): ScreenBox => {
      const width = node.measured?.width ?? node.width ?? fallback.width
      const height = node.measured?.height ?? node.height ?? fallback.height
      return { left: node.position.x * zoom + tx, top: node.position.y * zoom + ty, width: width * zoom, height: height * zoom }
    },
  }
}

/** Centre of a node in flow coordinates. */
export function nodeCentre(node: Pick<Node, 'position' | 'measured' | 'width' | 'height'>): { x: number; y: number } {
  const width = node.measured?.width ?? node.width ?? 80
  const height = node.measured?.height ?? node.height ?? 40
  return { x: node.position.x + width / 2, y: node.position.y + height / 2 }
}

/**
 * Chooses a smooth-step clearance from the available endpoint gap. Short links
 * stay compact; longer links get more breathing room so parallel routes and
 * branch labels are less likely to crowd node ports. Values are flow pixels.
 */
export function connectorLaneOffset(
  sourceX: number,
  sourceY: number,
  targetX: number,
  targetY: number,
  obstacles: readonly Pick<Node, 'id' | 'position' | 'measured' | 'width' | 'height'>[] = [],
  endpointIds: readonly string[] = [],
): number {
  const dx = targetX - sourceX
  const dy = targetY - sourceY
  const lengthSquared = dx * dx + dy * dy
  const gap = Math.max(Math.abs(dx), Math.abs(dy))
  const base = Math.max(18, Math.min(44, Math.round(gap * 0.22)))
  if (lengthSquared < 1) return base

  // Count only nodes that sit in the interior corridor between these endpoints.
  // Projection avoids treating nearby nodes beside the connection as obstacles.
  const endpointSet = new Set(endpointIds)
  const length = Math.sqrt(lengthSquared)
  const clearance = Math.max(42, Math.min(88, length * 0.16))
  let obstructions = 0
  for (const node of obstacles) {
    if (endpointSet.has(node.id)) continue
    const width = node.measured?.width ?? node.width ?? 180
    const height = node.measured?.height ?? node.height ?? 60
    const centreX = node.position.x + width / 2
    const centreY = node.position.y + height / 2
    const t = ((centreX - sourceX) * dx + (centreY - sourceY) * dy) / lengthSquared
    if (t <= 0.12 || t >= 0.88) continue
    const projectedX = sourceX + t * dx
    const projectedY = sourceY + t * dy
    const perpendicular = Math.hypot(centreX - projectedX, centreY - projectedY)
    const nodeRadius = Math.hypot(width / 2, height / 2)
    if (perpendicular <= clearance + nodeRadius) obstructions += 1
  }
  return Math.min(76, base + Math.min(obstructions, 3) * 12)
}

/** A connection wider than this (flow pixels, left to right) is drawn along a clear lane instead of one curve. */
export const LONG_CONNECTOR = 300
/** Horizontal room a long connection uses to turn into its lane after the source and out of it before the target. */
const LONG_BEND = 120
/** Clear space kept between a long connection's lane and any step it passes. */
const LANE_CLEARANCE = 14

type Obstacle = Pick<Node, 'id' | 'position' | 'measured' | 'width' | 'height'>

/**
 * Path for a connection that spans more than the gap between two neighbouring layers. Tidy leaves such a connection
 * its own clear lane, so the line turns into a free horizontal lane just after its source, runs straight past the
 * steps in between, and turns into its target only in the last gap, instead of cutting diagonally across the steps.
 * The lane is the source's height when that is clear, then the target's, then the nearest free gap above or below
 * the steps in the way. Returns null for ordinary connections, which keep their usual curve.
 * Result: [svg path, label x, label y].
 */
export function longConnectorPath(
  sourceX: number,
  sourceY: number,
  targetX: number,
  targetY: number,
  obstacles: readonly (Obstacle & { type?: string })[] = [],
  endpointIds: readonly string[] = [],
  corner: number | null = null,
): [string, number, number] | null {
  const dx = targetX - sourceX
  if (dx <= LONG_CONNECTOR || Math.abs(targetY - sourceY) < 2) return null
  const bend = Math.min(LONG_BEND, dx / 3)
  const runFrom = sourceX + bend, runTo = targetX - bend
  const skip = new Set(endpointIds)
  const boxes = obstacleBoxes(obstacles.filter(node => !skip.has(node.id))).filter(box => box.right > runFrom && box.left < runTo)
  const clear = (y: number) => boxes.every(box => y < box.top - LANE_CLEARANCE || y > box.bottom + LANE_CLEARANCE)
  const gaps = boxes.flatMap(box => [box.top - LANE_CLEARANCE * 2, box.bottom + LANE_CLEARANCE * 2])
    .sort((a, b) => Math.abs(a - sourceY) - Math.abs(b - sourceY) || a - b)
  const lane = [sourceY, targetY, ...gaps].find(clear) ?? sourceY
  const half = bend / 2
  if (corner != null) {
    // Square style: the same lane, drawn as straight segments with rounded corners.
    const points = [[sourceX, sourceY], [sourceX + half, sourceY], [sourceX + half, lane], [runTo + half, lane], [runTo + half, targetY], [targetX, targetY]]
    return [roundedPolyline(points, corner), (runFrom + runTo) / 2, lane]
  }
  const path = `M${sourceX},${sourceY} C${sourceX + half},${sourceY} ${sourceX + half},${lane} ${runFrom},${lane} L${runTo},${lane} C${runTo + half},${lane} ${runTo + half},${targetY} ${targetX},${targetY}`
  return [path, (runFrom + runTo) / 2, lane]
}

/** SVG path through the points with each corner rounded. Repeated and in-line points are skipped. */
export function roundedPolyline(input: number[][], radius: number): string {
  const points = input.filter((point, index) => index === 0 || point[0] !== input[index - 1][0] || point[1] !== input[index - 1][1])
  const corners = points.filter((point, index) => {
    if (index === 0 || index === points.length - 1) return true
    const [a, b] = [points[index - 1], points[index + 1]]
    return (point[0] - a[0]) * (b[1] - point[1]) !== (point[1] - a[1]) * (b[0] - point[0])
  })
  let path = `M${corners[0][0]},${corners[0][1]}`
  for (let i = 1; i < corners.length; i++) {
    const [x, y] = corners[i]
    if (i === corners.length - 1) { path += ` L${x},${y}`; break }
    const [px, py] = corners[i - 1], [nx, ny] = corners[i + 1]
    const inLength = Math.hypot(x - px, y - py), outLength = Math.hypot(nx - x, ny - y)
    const r = Math.min(radius, inLength / 2, outLength / 2)
    const ax = x - ((x - px) / inLength) * r, ay = y - ((y - py) / inLength) * r
    const bx = x + ((nx - x) / outLength) * r, by = y + ((ny - y) / outLength) * r
    path += ` L${ax},${ay} Q${x},${y} ${bx},${by}`
  }
  return path
}

/** Room under a step that shows Model / Memory / Tools plug-in ports and their + buttons. */
const PORT_ROW = 46

const SUB_PORT_TYPES = new Set(['ai_agent'])

type TypedObstacle = Obstacle & { type?: string }

/** Card boxes, with the plug-in port row under AI steps counted as part of the step. */
function obstacleBoxes(obstacles: readonly TypedObstacle[]) {
  return obstacles.map(node => {
    const width = node.measured?.width ?? node.width ?? 180
    const height = (node.measured?.height ?? node.height ?? 60) + (node.type && SUB_PORT_TYPES.has(node.type) ? PORT_ROW : 0)
    return { id: node.id, left: node.position.x, right: node.position.x + width, top: node.position.y, bottom: node.position.y + height }
  })
}
/** How far a row-to-row connection steps out past the cards (clear of their + buttons) before it turns, and the spacing between several. */
const WRAP_STEP = 60
const WRAP_SPACING = 14
/** Smallest clear horizontal strip that counts as the gap between two rows of a wrapped workflow. */
const ROW_GAP_MIN = 60

/** A connection's two ends, in canvas coordinates. */
export interface WrapEnds { id: string; sourceX: number; sourceY: number; targetX: number; targetY: number }

/**
 * Path for the connection that carries a wrapped workflow on to its next row: out of the last step of one row, down
 * past the right-hand end of that row, back along the clear gap between the rows, down past the left-hand start of
 * the next row and into its first step, so it never crosses a card. When several connections make the same jump
 * (`siblings`, this one included) each gets its own lane, nested so none of them cross. Returns null when the target
 * is not on a lower row with a clear gap above it, so the connection keeps its usual shape. `crossing`: the vertical
 * extent of every ordinary (non-jump, non-loop) connection on the canvas.
 * Result: [svg path, label x, label y].
 */
export function wrapConnectorPath(
  edge: WrapEnds,
  siblings: readonly WrapEnds[],
  obstacles: readonly TypedObstacle[],
  corner: number,
  crossing: readonly { top: number; bottom: number }[] = [],
): [string, number, number] | null {
  const { sourceX, sourceY, targetX, targetY } = edge
  if (targetX >= sourceX || targetY <= sourceY + ROW_GAP_MIN) return null
  const boxes = obstacleBoxes(obstacles).sort((a, b) => a.top - b.top)
  // Clear horizontal strips across the whole canvas: the gaps between rows.
  const strips: Array<{ top: number; bottom: number }> = []
  let reach = -Infinity
  for (const box of boxes) {
    if (reach !== -Infinity && box.top - reach >= ROW_GAP_MIN) strips.push({ top: reach, bottom: box.top })
    reach = Math.max(reach, box.bottom)
  }
  // The gap between the rows is a clear strip between the two ends that no ordinary connection runs across (a strip
  // inside a row always has a branch or a plug-in link crossing it). The lowest such strip, nearest the target.
  const gap = [...strips].reverse().find(strip => strip.top >= sourceY && strip.bottom <= targetY
    && !crossing.some(span => span.top < strip.top && span.bottom > strip.bottom))
  if (!gap) return null
  // The cards beside each upright part of the line: the source's row down to the gap, the target's row below it.
  const beside = (from: number, to: number) => boxes.filter(box => box.bottom > from && box.top < to)
  const rowRight = Math.max(sourceX, ...beside(sourceY, gap.top).map(box => box.right))
  const rowLeft = Math.min(targetX, ...beside(gap.bottom, targetY).map(box => box.left))
  // Every connection jumping the same gap, top to bottom: the top one runs outermost on the right, lowest in the gap
  // and innermost on the left, which keeps all of them apart.
  const jumping = siblings
    .filter(item => item.targetX < item.sourceX && item.sourceY <= gap.top && item.targetY >= gap.bottom)
    .sort((a, b) => a.sourceY - b.sourceY || a.targetY - b.targetY || a.id.localeCompare(b.id))
  const count = Math.max(1, jumping.length)
  const index = Math.max(0, jumping.findIndex(item => item.id === edge.id))
  const outX = rowRight + WRAP_STEP + (count - 1 - index) * WRAP_SPACING
  const laneY = (gap.top + gap.bottom) / 2 + ((count - 1) / 2 - index) * WRAP_SPACING
  const inX = rowLeft - WRAP_STEP - index * WRAP_SPACING
  const points = [[sourceX, sourceY], [outX, sourceY], [outX, laneY], [inX, laneY], [inX, targetY], [targetX, targetY]]
  return [roundedPolyline(points, corner), (outX + inX) / 2, laneY]
}

/** Space kept between a connection and any card it passes. */
const ROUTE_MARGIN = 14
/** How far a connection runs straight out of its source and straight into its target before it may turn. */
const ROUTE_STUB = 14
/** Extra cost of each turn, so routes stay straight and tidy instead of staircasing. */
const TURN_COST = 36

type Box = { left: number; right: number; top: number; bottom: number }

function segmentHitsBox(ax: number, ay: number, bx: number, by: number, box: Box): boolean {
  // Axis-aligned segments only. Touching a box edge is allowed; passing through its inside is not.
  if (ay === by) return ay > box.top && ay < box.bottom && Math.max(ax, bx) > box.left && Math.min(ax, bx) < box.right
  return ax > box.left && ax < box.right && Math.max(ay, by) > box.top && Math.min(ay, by) < box.bottom
}

/** The default left-to-right shape of a connection, as straight segments: out, across at the midpoint, in. */
function defaultRoute(sx: number, sy: number, tx: number, ty: number): number[][] {
  const midX = (sx + tx) / 2
  return [[sx, sy], [midX, sy], [midX, ty], [tx, ty]]
}

/**
 * Path for a connection that never crosses a card. When the ordinary route is clear this returns null and the
 * connection keeps its usual curve. When a card is in the way it finds the shortest tidy route out of the source,
 * around the cards, and into the target, using only horizontal and vertical lines with rounded corners.
 * The source's and target's own cards (`endpointIds`) are ignored. Returns null when no route is needed or none exists.
 * Result: [svg path, label x, label y].
 */
export function avoidingConnectorPath(
  sourceX: number,
  sourceY: number,
  targetX: number,
  targetY: number,
  obstacles: readonly TypedObstacle[] = [],
  endpointIds: readonly string[] = [],
  corner = 12,
): [string, number, number] | null {
  const skip = new Set(endpointIds)
  const all = obstacleBoxes(obstacles.filter(node => !skip.has(node.id)))
  if (all.length === 0) return null

  const direct = defaultRoute(sourceX, sourceY, targetX, targetY)
  const blocked = (route: number[][], margin: number) => route.some((point, index) => {
    if (index === 0) return false
    const [ax, ay] = route[index - 1]
    return all.some(box => segmentHitsBox(ax, ay, point[0], point[1], { left: box.left - margin, right: box.right + margin, top: box.top - margin, bottom: box.bottom + margin }))
  })
  if (targetX > sourceX + 2 * ROUTE_STUB && !blocked(direct, 4)) return null

  const startX = sourceX + ROUTE_STUB, endX = targetX - ROUTE_STUB
  // Only cards near the connection matter, which keeps this cheap on large workflows.
  const reach = 320
  const minX = Math.min(startX, endX) - reach, maxX = Math.max(startX, endX) + reach
  const minY = Math.min(sourceY, targetY) - reach, maxY = Math.max(sourceY, targetY) + reach
  const boxes: Box[] = all
    .filter(box => box.right > minX && box.left < maxX && box.bottom > minY && box.top < maxY)
    .map(box => ({ left: box.left - ROUTE_MARGIN, right: box.right + ROUTE_MARGIN, top: box.top - ROUTE_MARGIN, bottom: box.bottom + ROUTE_MARGIN }))
  const inside = (x: number, y: number) => boxes.some(box => x > box.left && x < box.right && y > box.top && y < box.bottom)
  if (inside(startX, sourceY) || inside(endX, targetY)) return null

  const uniq = (values: number[]) => [...new Set(values)].sort((a, b) => a - b)
  const xs = uniq([startX, endX, Math.min(startX, endX) - 40, Math.max(startX, endX) + 40, ...boxes.flatMap(box => [box.left, box.right])])
  const ys = uniq([sourceY, targetY, Math.min(sourceY, targetY) - 40, Math.max(sourceY, targetY) + 40, ...boxes.flatMap(box => [box.top, box.bottom])])
  const cols = xs.length, rows = ys.length
  const free = (ix: number, iy: number) => !inside(xs[ix], ys[iy])
  const stepClear = (ix: number, iy: number, jx: number, jy: number) => {
    const mx = (xs[ix] + xs[jx]) / 2, my = (ys[iy] + ys[jy]) / 2
    return !inside(mx, my)
  }
  const startIx = xs.indexOf(startX), startIy = ys.indexOf(sourceY)
  const endIx = xs.indexOf(endX), endIy = ys.indexOf(targetY)

  // Dijkstra over (cell, direction); a turn costs extra so the route stays straight.
  const DIRS: Array<[number, number]> = [[1, 0], [-1, 0], [0, 1], [0, -1]]
  const key = (ix: number, iy: number, dir: number) => (iy * cols + ix) * 4 + dir
  const dist = new Map<number, number>()
  const prev = new Map<number, number>()
  const heap: Array<[number, number]> = []
  const push = (cost: number, state: number) => {
    heap.push([cost, state]); let i = heap.length - 1
    while (i > 0) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p }
  }
  const pop = (): [number, number] | undefined => {
    const top = heap[0]; const last = heap.pop()
    if (heap.length > 0 && last) {
      heap[0] = last; let i = 0
      for (;;) {
        const l = 2 * i + 1, r = l + 1; let m = i
        if (l < heap.length && heap[l][0] < heap[m][0]) m = l
        if (r < heap.length && heap[r][0] < heap[m][0]) m = r
        if (m === i) break
        ;[heap[m], heap[i]] = [heap[i], heap[m]]; i = m
      }
    }
    return top
  }
  // The route leaves the source heading right, so that is the starting direction.
  const first = key(startIx, startIy, 0)
  dist.set(first, 0); push(0, first)
  let goal = -1
  while (heap.length > 0) {
    const [cost, state] = pop()!
    if (cost > (dist.get(state) ?? Infinity)) continue
    const dir = state % 4, cell = (state - dir) / 4, ix = cell % cols, iy = (cell - ix) / cols
    if (ix === endIx && iy === endIy) { goal = state; break }
    for (let d = 0; d < 4; d++) {
      const jx = ix + DIRS[d][0], jy = iy + DIRS[d][1]
      if (jx < 0 || jy < 0 || jx >= cols || jy >= rows || !free(jx, jy) || !stepClear(ix, iy, jx, jy)) continue
      const length = Math.abs(xs[jx] - xs[ix]) + Math.abs(ys[jy] - ys[iy])
      const next = cost + length + (d === dir ? 0 : TURN_COST)
      const nextKey = key(jx, jy, d)
      if (next < (dist.get(nextKey) ?? Infinity)) { dist.set(nextKey, next); prev.set(nextKey, state); push(next, nextKey) }
    }
  }
  if (goal < 0) return null

  const cells: number[][] = []
  for (let state: number | undefined = goal; state !== undefined; state = prev.get(state)) {
    const dir = state % 4, cell = (state - dir) / 4, ix = cell % cols, iy = (cell - ix) / cols
    cells.push([xs[ix], ys[iy]])
  }
  cells.reverse()
  const points = [[sourceX, sourceY], ...cells, [targetX, targetY]]
  // Label at the point halfway along the route.
  let total = 0
  for (let i = 1; i < points.length; i++) total += Math.abs(points[i][0] - points[i - 1][0]) + Math.abs(points[i][1] - points[i - 1][1])
  let walked = 0, labelX = points[0][0], labelY = points[0][1]
  for (let i = 1; i < points.length; i++) {
    const length = Math.abs(points[i][0] - points[i - 1][0]) + Math.abs(points[i][1] - points[i - 1][1])
    if (walked + length >= total / 2) {
      const t = length === 0 ? 0 : (total / 2 - walked) / length
      labelX = points[i - 1][0] + (points[i][0] - points[i - 1][0]) * t
      labelY = points[i - 1][1] + (points[i][1] - points[i - 1][1]) * t
      break
    }
    walked += length
  }
  return [roundedPolyline(points, corner), labelX, labelY]
}

/** Exposed for tests: does an axis-aligned route pass through any card (with a little breathing room)? */
export function routeCrossesCards(route: number[][], obstacles: readonly TypedObstacle[], endpointIds: readonly string[] = [], margin = 0): boolean {
  const skip = new Set(endpointIds)
  const boxes = obstacleBoxes(obstacles.filter(node => !skip.has(node.id)))
  return route.some((point, index) => index > 0 && boxes.some(box => segmentHitsBox(route[index - 1][0], route[index - 1][1], point[0], point[1], { left: box.left - margin, right: box.right + margin, top: box.top - margin, bottom: box.bottom + margin })))
}

/** A user's bend for one connection: added to both control points of its curve. (0, 0) is the default curve. */
export interface CurveOffset { x: number; y: number }

export interface CurveGeometry {
  /** SVG path: one cubic Bezier from the source port to the target port. */
  path: string
  /** Midpoint of the curve (t = 0.5), where its label and handle sit. */
  labelX: number
  labelY: number
  /** Source, first control, second control, target, in flow coordinates. */
  points: [number[], number[], number[], number[]]
}

const CURVE_CURVATURE = 0.25

/** Same control distance as xyflow's getBezierPath, so a default connection looks the same as before. */
function curveReach(distance: number) {
  return distance >= 0 ? 0.5 * distance : CURVE_CURVATURE * 25 * Math.sqrt(-distance)
}

/** The control point that leaves a port in the direction of its side. */
function curveControl(side: string, x1: number, y1: number, x2: number, y2: number): [number, number] {
  if (side === 'left') return [x1 - curveReach(x1 - x2), y1]
  if (side === 'top') return [x1, y1 - curveReach(y1 - y2)]
  if (side === 'bottom') return [x1, y1 + curveReach(y2 - y1)]
  return [x1 + curveReach(x2 - x1), y1]
}

/**
 * The smooth connection curve. The user's offset moves both control points, which bends the whole curve in that
 * direction. The midpoint moves by 0.75 of the offset, so `curveMidpointDelta` converts a drag back into an offset.
 */
export function curveGeometry(
  sourceX: number,
  sourceY: number,
  sourceSide: string,
  targetX: number,
  targetY: number,
  targetSide: string,
  offset: CurveOffset = { x: 0, y: 0 },
): CurveGeometry {
  const [c1x, c1y] = curveControl(sourceSide, sourceX, sourceY, targetX, targetY)
  const [c2x, c2y] = curveControl(targetSide, targetX, targetY, sourceX, sourceY)
  const p0 = [sourceX, sourceY]
  const p1 = [c1x + offset.x, c1y + offset.y]
  const p2 = [c2x + offset.x, c2y + offset.y]
  const p3 = [targetX, targetY]
  const mid = [0, 1].map(i => (p0[i] + 3 * p1[i] + 3 * p2[i] + p3[i]) / 8)
  return {
    path: `M${p0[0]},${p0[1]} C${p1[0]},${p1[1]} ${p2[0]},${p2[1]} ${p3[0]},${p3[1]}`,
    labelX: mid[0],
    labelY: mid[1],
    points: [p0, p1, p2, p3],
  }
}

/** Offset change that moves the curve's midpoint by the given flow-space distance. */
export const CURVE_MIDPOINT_RATIO = 0.75

/** True when the curve passes through any card other than the connection's own two ends. */
export function curveCrossesCards(curve: CurveGeometry, obstacles: readonly TypedObstacle[], endpointIds: readonly string[] = [], margin = 6): boolean {
  const skip = new Set(endpointIds)
  const boxes = obstacleBoxes(obstacles.filter(node => !skip.has(node.id)))
  if (boxes.length === 0) return false
  const [p0, p1, p2, p3] = curve.points
  const samples = 40
  for (let i = 1; i < samples; i++) {
    const t = i / samples, u = 1 - t
    const a = u * u * u, b = 3 * u * u * t, c = 3 * u * t * t, d = t * t * t
    const x = a * p0[0] + b * p1[0] + c * p2[0] + d * p3[0]
    const y = a * p0[1] + b * p1[1] + c * p2[1] + d * p3[1]
    if (boxes.some(box => x > box.left - margin && x < box.right + margin && y > box.top - margin && y < box.bottom + margin)) return true
  }
  return false
}
