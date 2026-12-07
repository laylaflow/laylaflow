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

/**
 * Where one loop-back connection runs. It leaves its source to the right (`out` pixels), runs back along a horizontal
 * `lane`, and drops into the top or bottom edge of its target card at its own spot (`entryX` from the target's left
 * edge; `entryY` from the target handle's height to that card edge). `side` is null when no clear corridor was found
 * and the loop falls back to entering through the target's left handle (`back` pixels before it).
 */
export interface LoopRoute { lane: number; out: number; back: number; side: 'top' | 'bottom' | null; entryX: number; entryY: number }

/** One backward connection, with the approximate ends of its line (right side of the source, left side of the target). */
export interface LoopRequest { id: string; source: string; target: string; sourceX: number; sourceY: number; targetX: number; targetY: number }

/** Space between two loop lanes sharing a corridor, and between loop entries side by side on one card. */
const LOOP_LANE_SPACING = 18
const LOOP_ENTRY_SPACING = 26
const LOOP_ENTRY_INSET = 24

/**
 * Plans every loop-back connection on the canvas together, so no two share any part of their path, and none shares
 * the target's left dot with the lines flowing into it. Each loop runs through the corridor between rows right next to
 * its target (above it; below it when the loop comes from lower down and the target has no plug-in ports there) and
 * drops into the card edge at its own point. Loops sharing a corridor take separate lanes; loops into one card take
 * separate entry points; loops out of one card turn at separate distances.
 */
export function planLoopBacks(requests: readonly LoopRequest[], obstacles: readonly LoopObstacle[]): Map<string, LoopRoute> {
  const plan = new Map<string, LoopRoute>()
  const boxes = obstacleBoxes(obstacles)
  const cards = new Map(obstacles.map(node => [node.id, {
    left: node.position.x,
    top: node.position.y,
    bottom: node.position.y + (node.measured?.height ?? node.height ?? 60),
    width: node.measured?.width ?? node.width ?? 180,
    ports: !!node.type && SUB_PORT_TYPES.has(node.type),
  }]))
  const taken: Array<{ id: string; left: number; right: number; top: number; bottom: number }> = []
  const entries = new Map<string, number>(), outCount = new Map<string, number>(), backCount = new Map<string, number>()
  // Inner loops first: shorter ones, then the ones that climb less. Each later loop nests outside the earlier ones:
  // it turns further out, runs on a lane further away and drops into the card further left, so loops never cross.
  const ordered = requests.filter(r => r.targetX <= r.sourceX - 10)
    .sort((a, b) => (a.sourceX - a.targetX) - (b.sourceX - b.targetX) || Math.abs(a.sourceY - a.targetY) - Math.abs(b.sourceY - b.targetY) || a.id.localeCompare(b.id))
  const sideOf = (request: LoopRequest): 'top' | 'bottom' => {
    const card = cards.get(request.target)
    return card && !card.ports && request.sourceY > card.bottom ? 'bottom' : 'top'
  }
  const entryTotal = new Map<string, number>()
  for (const request of ordered) entryTotal.set(`${request.target}:${sideOf(request)}`, (entryTotal.get(`${request.target}:${sideOf(request)}`) ?? 0) + 1)
  for (const request of ordered) {
    // Loops leaving steps in the same column turn in the same gap, so they share one count.
    const column = String(Math.round(request.sourceX / 20))
    const out = LOOP_STEP + LOOP_STAGGER * (outCount.get(column) ?? 0)
    outCount.set(column, (outCount.get(column) ?? 0) + 1)
    const right = request.sourceX + out
    const card = cards.get(request.target)
    let route: LoopRoute | null = null
    if (card) {
      const side = sideOf(request)
      const key = `${request.target}:${side}`
      const index = entries.get(key) ?? 0
      const slot = Math.max(0, (entryTotal.get(key) ?? 1) - 1 - index)
      const entryX = Math.min(card.width - LOOP_ENTRY_INSET, LOOP_ENTRY_INSET + LOOP_ENTRY_SPACING * slot)
      const x = card.left + entryX
      const blockers = [...boxes, ...taken].filter(box => box.id !== request.target && box.right > x - 4 && box.left < right + 4)
      const clear = (y: number) => blockers.every(box => y < box.top - 10 || y > box.bottom + 10)
      const edge = side === 'top' ? card.top : card.bottom
      const direction = side === 'top' ? -1 : 1
      // Nearest lanes first: the corridor right next to the card, then just past each step further out.
      const near = Array.from({ length: 4 }, (_, step) => edge + direction * (22 + LOOP_LANE_SPACING * step))
      const further = blockers.flatMap(box => side === 'top' ? [box.top - 22, box.top - 22 - LOOP_LANE_SPACING] : [box.bottom + 22, box.bottom + 22 + LOOP_LANE_SPACING])
        .filter(y => (y - edge) * direction > 0)
        .sort((a, b) => Math.abs(a - edge) - Math.abs(b - edge))
      for (const lane of [...near, ...further]) {
        if (route) break
        // The short drop from the lane into the card must not cross anything either.
        const drop = boxes.filter(box => box.id !== request.target && box.left < x && box.right > x)
          .every(box => box.bottom < Math.min(lane, edge) || box.top > Math.max(lane, edge))
        if (clear(lane) && drop) route = { lane, out, back: 0, side, entryX, entryY: edge - request.targetY }
      }
      if (route) entries.set(key, index + 1)
    }
    if (!route) {
      // No corridor next to the target: run round everything and enter through the left dot, turning a little further
      // out than any earlier loop into the same step.
      const back = LOOP_STEP + LOOP_STAGGER * (backCount.get(request.target) ?? 0)
      backCount.set(request.target, (backCount.get(request.target) ?? 0) + 1)
      const left = request.targetX - back
      const inRange = [...boxes, ...taken].filter(box => box.right > left && box.left < right)
      const ends = inRange.filter(box => box.id === request.source || box.id === request.target)
      const others = inRange.filter(box => box.id !== request.source && box.id !== request.target)
      const clear = (y: number) => others.every(box => y < box.top - LANE_CLEARANCE || y > box.bottom + LANE_CLEARANCE)
      const lowest = Math.max(request.sourceY, request.targetY, ...ends.map(box => box.bottom)) + LANE_CLEARANCE * 2
      const highest = Math.min(request.sourceY, request.targetY, ...ends.map(box => box.top)) - LANE_CLEARANCE * 2
      const below = [lowest, ...others.map(box => box.bottom + LANE_CLEARANCE * 2)].filter(y => y >= lowest).sort((x, y) => x - y).find(clear) ?? lowest
      const above = [highest, ...others.map(box => box.top - LANE_CLEARANCE * 2)].filter(y => y <= highest).sort((x, y) => y - x).find(clear) ?? highest
      route = { lane: Math.round(below - lowest <= highest - above ? below : above), out, back, side: null, entryX: 0, entryY: 0 }
    }
    plan.set(request.id, route)
    // The lane is now taken: later loops keep clear of it.
    const from = route.side ? (cards.get(request.target)?.left ?? request.targetX) + route.entryX : request.targetX - route.back
    taken.push({ id: `lane:${request.id}`, left: from, right, top: route.lane, bottom: route.lane })
  }
  return plan
}

/**
 * Path for a connection that goes backwards (a rejection sent back for revision, a retry). Tidy lays the flow out
 * without it, so it is drawn as a loop: out of the source to the right, back along its own lane, and down (or up)
 * into the target card at its own point. `route` comes from planLoopBacks so loops never share a path; without one,
 * the loop is planned on its own. Returns null for a connection that goes forwards.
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
  const right = sourceX + planned.out
  if (planned.side) {
    const x = targetX + planned.entryX
    const points = [[sourceX, sourceY], [right, sourceY], [right, planned.lane], [x, planned.lane], [x, targetY + planned.entryY]]
    return [roundedPolyline(points, corner), (x + right) / 2, planned.lane]
  }
  const left = targetX - planned.back
  const points = [[sourceX, sourceY], [right, sourceY], [right, planned.lane], [left, planned.lane], [left, targetY], [targetX, targetY]]
  return [roundedPolyline(points, corner), (left + right) / 2, planned.lane]
}
