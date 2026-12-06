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
  obstacles: readonly Obstacle[] = [],
  endpointIds: readonly string[] = [],
  corner: number | null = null,
): [string, number, number] | null {
  const dx = targetX - sourceX
  if (dx <= LONG_CONNECTOR || Math.abs(targetY - sourceY) < 2) return null
  const bend = Math.min(LONG_BEND, dx / 3)
  const runFrom = sourceX + bend, runTo = targetX - bend
  const skip = new Set(endpointIds)
  const boxes = obstacles.filter(node => !skip.has(node.id)).map(node => {
    const width = node.measured?.width ?? node.width ?? 180
    const height = node.measured?.height ?? node.height ?? 60
    return { left: node.position.x, right: node.position.x + width, top: node.position.y, bottom: node.position.y + height }
  }).filter(box => box.right > runFrom && box.left < runTo)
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

/**
 * Path for a connection that goes backwards (a rejection sent back for revision, a retry). Tidy lays the flow out
 * without it, so it is drawn as a loop: out of the source, round the steps in between through the nearest clear lane
 * above or below them, and back into the target from its left. Returns null for a connection that goes forwards.
 * Result: [svg path, label x, label y].
 */
export function loopBackPath(
  sourceX: number,
  sourceY: number,
  targetX: number,
  targetY: number,
  obstacles: readonly Obstacle[] = [],
  endpointIds: readonly string[] = [],
  corner = 18,
): [string, number, number] | null {
  if (targetX > sourceX - 10) return null
  const left = targetX - LOOP_STEP, right = sourceX + LOOP_STEP
  const skip = new Set(endpointIds)
  const boxes = obstacles.map(node => {
    const width = node.measured?.width ?? node.width ?? 180
    const height = node.measured?.height ?? node.height ?? 60
    return { id: node.id, left: node.position.x, right: node.position.x + width, top: node.position.y, bottom: node.position.y + height }
  }).filter(box => box.right > left && box.left < right)
  // The source and target cards themselves must be cleared too, so the lane starts beyond both of them.
  const ends = boxes.filter(box => skip.has(box.id))
  const others = boxes.filter(box => !skip.has(box.id))
  const clear = (y: number) => others.every(box => y < box.top - LANE_CLEARANCE || y > box.bottom + LANE_CLEARANCE)
  const lowest = Math.max(sourceY, targetY, ...ends.map(box => box.bottom)) + LANE_CLEARANCE * 2
  const highest = Math.min(sourceY, targetY, ...ends.map(box => box.top)) - LANE_CLEARANCE * 2
  const below = [lowest, ...others.map(box => box.bottom + LANE_CLEARANCE * 2)].filter(y => y >= lowest).sort((a, b) => a - b).find(clear) ?? lowest
  const above = [highest, ...others.map(box => box.top - LANE_CLEARANCE * 2)].filter(y => y <= highest).sort((a, b) => b - a).find(clear) ?? highest
  const lane = below - lowest <= highest - above ? below : above
  const points = [[sourceX, sourceY], [right, sourceY], [right, lane], [left, lane], [left, targetY], [targetX, targetY]]
  return [roundedPolyline(points, corner), (left + right) / 2, lane]
}
