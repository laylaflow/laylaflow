/**
 * Auto-layout: left-to-right layers, with fewer crossing lines, and group
 * frames and notes that stay with their steps.
 *
 *  1. Layer = longest path from a start step. Cycles and steps with unknown
 *     endpoints go in a final layer, as before.
 *  2. Order inside each layer by the average position of neighbours
 *     (barycenter), swept down and up a few times. Ties keep the current order.
 *  3. Group frames: each step inside a frame (by centre, the same rule that
 *     decides what a frame carries) belongs to that frame's lane. Lanes are
 *     stacked vertically so a frame can wrap its steps without covering any
 *     other step. Steps in no frame share the last lane. With no frames there
 *     is a single lane, which is the plain layout.
 *  4. Each frame is re-wrapped around its steps' new positions. Notes keep
 *     their offset from the nearest step. A frame with no steps stays where it is.
 *
 * Pure and deterministic. Never changes node data, edges or variables.
 */

import { isSubNodeType, portsFor, readAttachments } from './sub-nodes'
import type { WorkflowAnnotation, WorkflowDefinition } from '@/lib/types'
import { annotationsOf, DEFAULT_NODE_SIZE, frameAround, membersOfFrame } from '@/lib/annotations'

const X0 = 80
const Y0 = 80
const COLUMN = 280
const ROW = 160
/** Room above and below a lane for its frame: padding plus title. */
const LANE_GAP = 140
const SWEEPS = 4
/**
 * A long chain laid out in one row becomes a thin line far wider than the screen.
 * Past this many layers the flow wraps onto the next band down, like lines of text.
 * Only for workflows without group frames (frames keep their own lanes).
 */
export const MAX_LAYERS_PER_ROW = 6
/** Space between one band and the next. */
const BAND_GAP = 120

export type NodeSizes = Record<string, { width?: number; height?: number }>

/**
 * Lays out the steps and their connections, then hangs each sub-node (a Chat Model) just below the step it plugs into,
 * so the plug-in connections never take part in the left-to-right flow.
 */
export function autoLayoutWorkflow(definition: WorkflowDefinition, sizes: NodeSizes = {}): WorkflowDefinition {
  const subs = definition.nodes.filter(node => isSubNodeType(node.type))
  if (subs.length === 0) return layoutSteps(definition, sizes)
  const subIds = new Set(subs.map(node => node.id))
  const steps = layoutSteps({ ...definition, nodes: definition.nodes.filter(node => !subIds.has(node.id)), edges: definition.edges.filter(edge => !subIds.has(edge.source) && !subIds.has(edge.target)) }, sizes)
  const placed = new Map(steps.nodes.map(node => [node.id, node.position]))
  const attachments = readAttachments(definition).valid
  const hung = subs.map(node => {
    const attachment = attachments.find(item => item.sub.id === node.id)
    const at = attachment ? placed.get(attachment.parent.id) : undefined
    if (!attachment || !at) return node
    // Each port has its own spot under the step, so a Chat Model and a Memory never overlap.
    const slot = Math.max(0, portsFor(attachment.parent.type).indexOf(attachment.port))
    // Several sub-nodes on one port (Tools) line up to the right of each other.
    const rank = attachments.filter(item => item.parent.id === attachment.parent.id && item.port.handle === attachment.port.handle).findIndex(item => item.sub.id === node.id)
    return { ...node, position: { x: at.x - 10 + slot * 140 + rank * 120, y: at.y + (sizes[attachment.parent.id]?.height || DEFAULT_NODE_SIZE.height) + 90 } }
  })
  return { ...steps, nodes: [...steps.nodes, ...hung] }
}

function layoutSteps(definition: WorkflowDefinition, sizes: NodeSizes): WorkflowDefinition {
  const ids = definition.nodes.map(node => node.id)
  const known = new Set(ids)
  const indegree = new Map(ids.map(id => [id, 0]))
  const outgoing = new Map(ids.map(id => [id, [] as string[]]))
  const incoming = new Map(ids.map(id => [id, [] as string[]]))
  for (const edge of definition.edges) {
    if (!known.has(edge.source) || !known.has(edge.target)) continue
    outgoing.get(edge.source)!.push(edge.target)
    incoming.get(edge.target)!.push(edge.source)
    indegree.set(edge.target, indegree.get(edge.target)! + 1)
  }

  // 1. Layers.
  const layer = new Map(ids.map(id => [id, 0]))
  const remaining = new Map(indegree)
  const queue = ids.filter(id => remaining.get(id) === 0)
  const visited = new Set<string>()
  while (queue.length) {
    const id = queue.shift()!
    if (visited.has(id)) continue
    visited.add(id)
    for (const target of outgoing.get(id) || []) {
      layer.set(target, Math.max(layer.get(target) || 0, (layer.get(id) || 0) + 1))
      remaining.set(target, remaining.get(target)! - 1)
      if (remaining.get(target) === 0) queue.push(target)
    }
  }
  const maxLayer = Math.max(0, ...layer.values())
  for (const id of ids) if (!visited.has(id)) layer.set(id, maxLayer + 1)
  const depthCount = Math.max(0, ...layer.values()) + 1

  // 2. Order inside layers.
  const columns: string[][] = Array.from({ length: depthCount }, () => [])
  for (const id of ids) columns[layer.get(id)!].push(id)
  const rowOf = new Map<string, number>()
  const reindex = () => columns.forEach(column => column.forEach((id, index) => rowOf.set(id, index)))
  reindex()
  const average = (id: string, neighbours: string[]) => {
    const placed = neighbours.filter(n => layer.get(n) !== layer.get(id))
    return placed.length ? placed.reduce((sum, n) => sum + rowOf.get(n)!, 0) / placed.length : rowOf.get(id)!
  }
  for (let sweep = 0; sweep < SWEEPS; sweep++) {
    const down = sweep % 2 === 0
    const order = down ? columns.map((_, i) => i) : columns.map((_, i) => columns.length - 1 - i)
    for (const depth of order) {
      const column = columns[depth]
      const keyed = column.map((id, index) => ({ id, index, key: average(id, down ? incoming.get(id)! : outgoing.get(id)!) }))
      keyed.sort((a, b) => a.key - b.key || a.index - b.index)
      columns[depth] = keyed.map(item => item.id)
      columns[depth].forEach((id, index) => rowOf.set(id, index))
    }
  }

  // 3. Lanes, one per frame that holds steps, then one for everything else.
  const frames = annotationsOf(definition).filter(a => a.kind === 'group')
  const boxes = definition.nodes.map(node => ({ id: node.id, position: node.position, ...sizes[node.id] }))
  const laneOf = new Map<string, number>()
  const laneFrames: WorkflowAnnotation[] = []
  for (const frame of frames) {
    const members = membersOfFrame(frame, boxes).filter(id => !laneOf.has(id))
    if (members.length === 0) continue
    const lane = laneFrames.length
    laneFrames.push(frame)
    for (const id of members) laneOf.set(id, lane)
  }
  const otherLane = laneFrames.length
  for (const id of ids) if (!laneOf.has(id)) laneOf.set(id, otherLane)

  // Lanes read top to bottom in the order their steps already appear.
  const laneMean = (lane: number) => {
    const rows = ids.filter(id => laneOf.get(id) === lane).map(id => rowOf.get(id)!)
    return rows.length ? rows.reduce((a, b) => a + b, 0) / rows.length : Infinity
  }
  const laneOrder = Array.from({ length: otherLane + 1 }, (_, lane) => lane)
    .sort((a, b) => (a === otherLane ? 1 : 0) - (b === otherLane ? 1 : 0) || laneMean(a) - laneMean(b) || a - b)

  const rowsInLane = new Map<number, number>()
  const slot = new Map<string, number>()
  for (const column of columns) {
    const used = new Map<number, number>()
    for (const lane of laneOrder) {
      for (const id of column) {
        if (laneOf.get(id) !== lane) continue
        const index = used.get(lane) ?? 0
        slot.set(id, index)
        used.set(lane, index + 1)
      }
    }
    for (const [lane, count] of used) rowsInLane.set(lane, Math.max(rowsInLane.get(lane) ?? 0, count))
  }
  const laneTop = new Map<number, number>()
  let cursor = Y0
  for (const lane of laneOrder) {
    const rows = rowsInLane.get(lane) ?? 0
    if (rows === 0) continue
    laneTop.set(lane, cursor)
    cursor += rows * ROW + (lane === otherLane ? 0 : LANE_GAP)
  }

  const positions = new Map<string, { x: number; y: number }>()
  const wrap = laneFrames.length === 0 && depthCount > MAX_LAYERS_PER_ROW
  const bandTop: number[] = []
  if (wrap) {
    let top = Y0
    for (let band = 0; band * MAX_LAYERS_PER_ROW < depthCount; band++) {
      bandTop.push(top)
      const rows = Math.max(1, ...columns.slice(band * MAX_LAYERS_PER_ROW, (band + 1) * MAX_LAYERS_PER_ROW).map(column => column.length))
      top += rows * ROW + BAND_GAP
    }
  }
  for (const id of ids) {
    const depth = layer.get(id)!
    if (wrap) {
      positions.set(id, { x: X0 + (depth % MAX_LAYERS_PER_ROW) * COLUMN, y: bandTop[Math.floor(depth / MAX_LAYERS_PER_ROW)] + slot.get(id)! * ROW })
    } else {
      positions.set(id, { x: X0 + depth * COLUMN, y: (laneTop.get(laneOf.get(id)!) ?? Y0) + slot.get(id)! * ROW })
    }
  }
  const nodes = definition.nodes.map(node => ({ ...node, position: positions.get(node.id) || node.position }))

  // 4. Frames and notes.
  if (!definition.annotations?.length) return { ...definition, nodes }
  const nearest = (point: { x: number; y: number }) => {
    let best: { id: string; dx: number; dy: number } | null = null
    let bestDistance = Infinity
    for (const node of definition.nodes) {
      const size = { width: sizes[node.id]?.width || DEFAULT_NODE_SIZE.width, height: sizes[node.id]?.height || DEFAULT_NODE_SIZE.height }
      const dx = point.x - (node.position.x + size.width / 2), dy = point.y - (node.position.y + size.height / 2)
      const distance = dx * dx + dy * dy
      if (distance < bestDistance) { bestDistance = distance; best = { id: node.id, dx, dy } }
    }
    return best
  }
  const annotations = annotationsOf(definition).map(annotation => {
    if (annotation.kind === 'group') {
      const lane = laneFrames.indexOf(annotation)
      if (lane === -1) return annotation
      const members = nodes.filter(node => laneOf.get(node.id) === lane).map(node => ({ id: node.id, position: node.position, ...sizes[node.id] }))
      const box = frameAround(members)
      return box ? { ...annotation, x: Math.round(box.x), y: Math.round(box.y), width: Math.round(box.width), height: Math.round(box.height) } : annotation
    }
    const anchor = nearest({ x: annotation.x + annotation.width / 2, y: annotation.y + annotation.height / 2 })
    if (!anchor) return annotation
    const moved = positions.get(anchor.id)!
    const size = { width: sizes[anchor.id]?.width || DEFAULT_NODE_SIZE.width, height: sizes[anchor.id]?.height || DEFAULT_NODE_SIZE.height }
    return { ...annotation, x: Math.round(moved.x + size.width / 2 + anchor.dx - annotation.width / 2), y: Math.round(moved.y + size.height / 2 + anchor.dy - annotation.height / 2) }
  })
  return { ...definition, nodes, annotations }
}
