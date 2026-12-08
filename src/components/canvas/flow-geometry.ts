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
