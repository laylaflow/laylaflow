import { useStore, type Node } from '@xyflow/react'

export interface ScreenBox { left: number; top: number; width: number; height: number }

/**
 * Projects flow coordinates into the canvas container's own pixel space.
 * Reads the viewport transform from the flow store, so it re-renders on every
 * pan and zoom with no DOM observers. Overlays that are siblings of the flow
 * element and absolutely positioned inside the same container use this.
 */
export function useFlowProjector() {
  const [tx, ty, zoom] = useStore(s => s.transform)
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

/** How far a loop-back connection steps out to the side of its source and target before it turns. */
const LOOP_STEP = 36
/** Extra step-out for each further loop into the same target (or out of the same source), so their turns never overlap. */
const LOOP_STAGGER = 18
/** Room under a step that shows Model / Memory / Tools plug-in ports and their + buttons. */
const PORT_ROW = 46

const SUB_PORT_TYPES = new Set(['ai_agent'])

type LoopObstacle = Obstacle & { type?: string }

/** Card boxes, with the plug-in port row under AI steps counted as part of the step. */
function obstacleBoxes(obstacles: readonly LoopObstacle[]) {
  return obstacles.map(node => {
    const width = node.measured?.width ?? node.width ?? 180
    const height = (node.measured?.height ?? node.height ?? 60) + (node.type && SUB_PORT_TYPES.has(node.type) ? PORT_ROW : 0)
    return { id: node.id, left: node.position.x, right: node.position.x + width, top: node.position.y, bottom: node.position.y + height }
  })
}

/** Where one loop-back connection runs: its horizontal lane, and how far it steps out of the source and before the target. */
export interface LoopRoute { lane: number; out: number; back: number }

/** One backward connection, with the approximate ends of its line (right side of the source, left side of the target). */
export interface LoopRequest { id: string; source: string; target: string; sourceX: number; sourceY: number; targetX: number; targetY: number }

/**
 * Plans every loop-back connection on the canvas together, so no two of them share a path. Shorter loops are placed
 * first and stay closest to the steps; each placed lane then counts as taken for the loops after it, and loops into the
 * same target (or out of the same source) step out a little further each, so their turns sit side by side.
 */
export function planLoopBacks(requests: readonly LoopRequest[], obstacles: readonly LoopObstacle[]): Map<string, LoopRoute> {
  const plan = new Map<string, LoopRoute>()
  const boxes = obstacleBoxes(obstacles)
  const taken: Array<{ id: string; left: number; right: number; top: number; bottom: number }> = []
  const intoCount = new Map<string, number>(), outCount = new Map<string, number>()
  const ordered = requests.filter(r => r.targetX <= r.sourceX - 10)
    .sort((a, b) => (a.sourceX - a.targetX) - (b.sourceX - b.targetX) || a.id.localeCompare(b.id))
  for (const request of ordered) {
    const back = LOOP_STEP + LOOP_STAGGER * (intoCount.get(request.target) ?? 0)
    const out = LOOP_STEP + LOOP_STAGGER * (outCount.get(request.source) ?? 0)
    intoCount.set(request.target, (intoCount.get(request.target) ?? 0) + 1)
    outCount.set(request.source, (outCount.get(request.source) ?? 0) + 1)
    const left = request.targetX - back, right = request.sourceX + out
    const inRange = [...boxes, ...taken].filter(box => box.right > left && box.left < right)
    const ends = inRange.filter(box => box.id === request.source || box.id === request.target)
    const others = inRange.filter(box => box.id !== request.source && box.id !== request.target)
    const clear = (y: number) => others.every(box => y < box.top - LANE_CLEARANCE || y > box.bottom + LANE_CLEARANCE)
    const lowest = Math.max(request.sourceY, request.targetY, ...ends.map(box => box.bottom)) + LANE_CLEARANCE * 2
    const highest = Math.min(request.sourceY, request.targetY, ...ends.map(box => box.top)) - LANE_CLEARANCE * 2
    const below = [lowest, ...others.map(box => box.bottom + LANE_CLEARANCE * 2)].filter(y => y >= lowest).sort((x, y) => x - y).find(clear) ?? lowest
    const above = [highest, ...others.map(box => box.top - LANE_CLEARANCE * 2)].filter(y => y <= highest).sort((x, y) => y - x).find(clear) ?? highest
    const lane = Math.round(below - lowest <= highest - above ? below : above)
    plan.set(request.id, { lane, out, back })
    // The lane and both turns are now taken: later loops keep clear of them.
    taken.push({ id: `lane:${request.id}`, left, right, top: lane, bottom: lane })
  }
  return plan
}

/**
 * Path for a connection that goes backwards (a rejection sent back for revision, a retry). Tidy lays the flow out
 * without it, so it is drawn as a loop: out of the source, round the steps in between through a clear lane above or
 * below them, and back into the target from its left. `route` comes from planLoopBacks so loops never overlap; without
 * one, the loop is planned on its own. Returns null for a connection that goes forwards.
 * Result: [svg path, label x, label y].
 */
export function loopBackPath(
  sourceX: number,
  sourceY: number,
  targetX: number,
  targetY: number,
  obstacles: readonly LoopObstacle[] = [],
  endpointIds: readonly string[] = [],
  corner = 18,
  route?: LoopRoute | null,
): [string, number, number] | null {
  if (targetX > sourceX - 10) return null
  const planned = route ?? planLoopBacks([{ id: 'loop', source: endpointIds[0] ?? '', target: endpointIds[1] ?? '', sourceX, sourceY, targetX, targetY }], obstacles).get('loop')!
  const left = targetX - planned.back, right = sourceX + planned.out
  const points = [[sourceX, sourceY], [right, sourceY], [right, planned.lane], [left, planned.lane], [left, targetY], [targetX, targetY]]
  return [roundedPolyline(points, corner), (left + right) / 2, planned.lane]
}
