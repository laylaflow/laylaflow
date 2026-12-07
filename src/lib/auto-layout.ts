/**
 * Auto-layout ("Tidy"): left-to-right layers with clean, aligned connections.
 *
 *  1. Layer = longest path from a start step. Cycles and steps with unknown
 *     endpoints go in a final layer.
 *  2. A connection that skips layers gets invisible waypoints in the layers it
 *     passes, so it has its own clear lane and no step sits on top of it.
 *  3. Order inside each layer by the average position of neighbours
 *     (barycenter), swept down and up a few times. A branch's outputs count in
 *     the order their ports sit on the step (true above false, routes in their
 *     listed order, error last), so branch lines never cross at the split.
 *  4. Vertical positions: each step lines up with the steps it connects to, so a
 *     straight chain is one straight line, a branch fans out evenly around the
 *     step it leaves, and a merge sits centred between the steps that feed it.
 *     Steps keep their order and never overlap.
 *  5. Group frames: each step inside a frame belongs to that frame's lane. Lanes
 *     are stacked vertically so a frame wraps its steps without covering any
 *     other step. Steps in no frame share the last lane.
 *  6. Steps with plugged-in sub-nodes (Chat Model, Memory, Tools) reserve room
 *     below and beside them for that row, so the row never overlaps the next step.
 *  7. Frames are re-wrapped around their steps; notes keep their offset from the
 *     nearest step. A frame with no steps stays where it is.
 *
 * Pure and deterministic. Never changes node data, edges or variables.
 */

import { isSubNodeType, portsFor, readAttachments } from './sub-nodes'
import type { WorkflowAnnotation, WorkflowDefinition, WorkflowEdge, WorkflowNode } from '@/lib/types'
import { annotationsOf, DEFAULT_NODE_SIZE, frameAround, membersOfFrame } from '@/lib/annotations'

const X0 = 80
const Y0 = 80
/** Smallest distance from one layer's left edge to the next. */
const COLUMN = 280
/** Smallest clear space between the widest thing in a layer and the next layer. */
const MIN_COLUMN_GAP = 80
/** Smallest distance between the centres of two steps stacked in one layer. */
const ROW = 160
/** Smallest clear space between two steps stacked in one layer. */
const ROW_GAP = 64
/** Clear space next to an invisible waypoint of a long connection. */
const WAYPOINT_GAP = 36
/** Room above and below a lane for its frame: padding plus title. */
const LANE_GAP = 140
/** Odd, so the last sweep runs left to right and every step follows the steps that feed it. */
const SWEEPS = 7
const ALIGN_PASSES = 8
/**
 * A long straight chain laid out in one row becomes a thin line far wider than the screen.
 * Past this many layers a chain with no branches wraps onto the next band down, like lines of text.
 * Workflows with branches or group frames always stay on one line, so no connection has to run back across the canvas.
 */
export const MAX_LAYERS_PER_ROW = 6
/** Space between one band and the next. */
const BAND_GAP = 120

/** Where a sub-node row hangs under its step. Shared with the sub-node placement below. */
const SUB_DROP = 90
/** Space between sub-nodes in a row, and how many sit in one row before wrapping. */
const SUB_GAP = 24
const SUB_PER_ROW = 6
const SUB_SIZE = { width: 110, height: 96 }
/** Room under a step for its plug-in port labels and + buttons. */
const PORT_ROW = 46

export type NodeSizes = Record<string, { width?: number; height?: number }>

/** Event the canvas listens for: tidy the whole workflow once its cards have been measured. */
export const TIDY_REQUEST_EVENT = 'laylaflow:tidy-request'

/**
 * Asks the open canvas to run Tidy with the real card sizes, after a whole new workflow lands on it (a template, an
 * import, a sketch). The definition is already laid out with default sizes, so nothing breaks if no canvas is open.
 */
export function requestCanvasTidy() {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(TIDY_REQUEST_EVENT))
}

const sizeOf = (sizes: NodeSizes, id: string) => ({
  width: sizes[id]?.width || DEFAULT_NODE_SIZE.width,
  height: sizes[id]?.height || DEFAULT_NODE_SIZE.height,
})

/**
 * Lays out the steps and their connections, then hangs each sub-node (a Chat Model, Memory or Tool) in a row just
 * below the step it plugs into, so the plug-in connections never take part in the left-to-right flow.
 */
export function autoLayoutWorkflow(definition: WorkflowDefinition, sizes: NodeSizes = {}): WorkflowDefinition {
  const subs = definition.nodes.filter(node => isSubNodeType(node.type))
  const subIds = new Set(subs.map(node => node.id))
  const attachments = subs.length ? readAttachments(definition).valid : []

  // Where each attached sub-node sits relative to its step's top-left corner: in neat rows centred under the step,
  // Chat Model first, then Memory, then each Tool, wrapping onto a new row after SUB_PER_ROW, so the dashed plug-in
  // lines fan out evenly from the step's ports. `left` is how far that row reaches to the left of the card.
  const subOffset = new Map<string, { parent: string; dx: number; dy: number }>()
  const footprint = new Map<string, { width: number; height: number; left?: number }>()
  const byParent = new Map<string, typeof attachments>()
  for (const attachment of attachments) {
    if (subIds.has(attachment.parent.id)) continue
    const list = byParent.get(attachment.parent.id) ?? []
    list.push(attachment)
    byParent.set(attachment.parent.id, list)
  }
  for (const [parent, list] of byParent) {
    const ports = portsFor(list[0].parent.type)
    const ordered = [...list].sort((x, y) => ports.indexOf(x.port) - ports.indexOf(y.port))
    const card = sizeOf(sizes, parent)
    const subSize = (id: string) => ({ width: sizes[id]?.width || SUB_SIZE.width, height: sizes[id]?.height || SUB_SIZE.height })
    const cellWidth = Math.max(...ordered.map(item => subSize(item.sub.id).width)) + SUB_GAP
    const cellHeight = Math.max(...ordered.map(item => subSize(item.sub.id).height)) + SUB_GAP + 14
    let left = 0, right = card.width, bottom = card.height
    for (let start = 0, row = 0; start < ordered.length; start += SUB_PER_ROW, row++) {
      const rowItems = ordered.slice(start, start + SUB_PER_ROW)
      const rowWidth = rowItems.length * cellWidth - SUB_GAP
      const rowLeft = card.width / 2 - rowWidth / 2
      rowItems.forEach((item, index) => {
        const dx = Math.round(rowLeft + index * cellWidth)
        const dy = card.height + SUB_DROP + row * cellHeight
        subOffset.set(item.sub.id, { parent, dx, dy })
        left = Math.max(left, -dx)
        right = Math.max(right, dx + subSize(item.sub.id).width)
        bottom = Math.max(bottom, dy + subSize(item.sub.id).height)
      })
    }
    footprint.set(parent, { width: right + left, height: bottom, left })
  }

  // A step that shows plug-in ports (Model / Memory / Tools) keeps room for that row and its + buttons, even with
  // nothing plugged in, so no other step or line sits on top of them.
  for (const node of definition.nodes) {
    if (subIds.has(node.id) || portsFor(node.type).length === 0) continue
    const room = footprint.get(node.id) ?? sizeOf(sizes, node.id)
    footprint.set(node.id, { ...room, height: Math.max(room.height, sizeOf(sizes, node.id).height + PORT_ROW) })
  }

  const stepsOnly = subs.length
    ? { ...definition, nodes: definition.nodes.filter(node => !subIds.has(node.id)), edges: definition.edges.filter(edge => !subIds.has(edge.source) && !subIds.has(edge.target)) }
    : definition
  const steps = layoutSteps(stepsOnly, sizes, footprint)
  if (subs.length === 0) return steps

  const placed = new Map(steps.nodes.map(node => [node.id, node.position]))
  const hung = subs.map(node => {
    const offset = subOffset.get(node.id)
    const at = offset ? placed.get(offset.parent) : undefined
    if (!offset || !at) return node
    return { ...node, position: { x: at.x + offset.dx, y: at.y + offset.dy } }
  })
  // The steps were laid out without the plug-in connections; hand every original connection back unchanged.
  const moved = new Map([...steps.nodes, ...hung].map(node => [node.id, node]))
  return { ...steps, edges: definition.edges, nodes: definition.nodes.map(node => moved.get(node.id) ?? node) }
}

/** Where a connection leaves its step, as a fraction from -0.5 (top) to 0.5 (bottom). */
function portFraction(node: WorkflowNode | undefined, handle: string | null | undefined): number {
  if (!node || !handle || handle === 'source-1' || handle === 'output') return 0
  if (handle === 'error') return 0.45
  const order = node.type === 'condition' ? ['true', 'false']
    : node.type === 'human_approval' ? ['approved', 'rejected']
    : node.type === 'router' ? String((node.data as Record<string, unknown>)?.routes || 'primary,secondary').split(',').map(route => route.trim()).filter(Boolean)
    : []
  const index = order.indexOf(handle)
  if (index === -1) return 0
  return (index + 1) / (order.length + 1) - 0.5
}

/** Handles whose connections may go backwards. Their edges are the first choice when a cycle has to be broken. */
const LOOP_HANDLES = new Set(['rejected', 'retry'])

/**
 * The connections that close a cycle, found by a depth-first walk from the start steps. Plain connections are walked
 * before loop handles (rejected, retry), so when a cycle exists it is the loop-back connection that gets set aside.
 */
export function findLoopBackEdges(ids: string[], edges: WorkflowEdge[]): Set<string> {
  const out = new Map(ids.map(id => [id, [] as WorkflowEdge[]]))
  const indegree = new Map(ids.map(id => [id, 0]))
  for (const edge of edges) { out.get(edge.source)?.push(edge); indegree.set(edge.target, (indegree.get(edge.target) ?? 0) + 1) }
  for (const list of out.values()) list.sort((a, b) => Number(LOOP_HANDLES.has(a.sourceHandle ?? '')) - Number(LOOP_HANDLES.has(b.sourceHandle ?? '')))
  const state = new Map<string, 0 | 1 | 2>(ids.map(id => [id, 0]))
  const back = new Set<string>()
  const walk = (root: string) => {
    const stack: Array<{ id: string; next: number }> = [{ id: root, next: 0 }]
    state.set(root, 1)
    while (stack.length) {
      const top = stack[stack.length - 1]
      const list = out.get(top.id) ?? []
      if (top.next >= list.length) { state.set(top.id, 2); stack.pop(); continue }
      const edge = list[top.next++]
      const seen = state.get(edge.target)
      if (seen === 1) back.add(edge.id)
      else if (seen === 0) { state.set(edge.target, 1); stack.push({ id: edge.target, next: 0 }) }
    }
  }
  // Start steps first, then anything only reachable through a cycle, in the order the steps were added.
  for (const id of ids) if (indegree.get(id) === 0 && state.get(id) === 0) walk(id)
  for (const id of ids) if (state.get(id) === 0) walk(id)
  return back
}

interface Item { id: string; real: boolean; layer: number; lane: number }
/** `branch`: the connection leaves through a named output (true/false, approved/rejected, a route, error). */
interface Link { from: string; to: string; port: number; branch: boolean }

function layoutSteps(definition: WorkflowDefinition, sizes: NodeSizes, footprint: Map<string, { width: number; height: number; left?: number }>): WorkflowDefinition {
  const ids = definition.nodes.map(node => node.id)
  const byId = new Map(definition.nodes.map(node => [node.id, node]))
  const known = new Set(ids)
  const connected = definition.edges.filter(edge => known.has(edge.source) && known.has(edge.target) && edge.source !== edge.target)
  // Loop-back connections (a rejection sent back for revision, a retry) point backwards on purpose. They are left out
  // of the layout so the rest still flows left to right; the canvas draws them as a loop under the steps.
  const loopBack = findLoopBackEdges(ids, connected)
  const edges: WorkflowEdge[] = connected.filter(edge => !loopBack.has(edge.id))
  const indegree = new Map(ids.map(id => [id, 0]))
  const outgoing = new Map(ids.map(id => [id, [] as string[]]))
  for (const edge of edges) {
    outgoing.get(edge.source)!.push(edge.target)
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
  const depthCount = ids.length ? Math.max(0, ...layer.values()) + 1 : 0

  // Lanes, one per frame that holds steps, then one for everything else.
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

  // 2. Items: the steps plus invisible waypoints for connections that skip layers.
  const items = new Map<string, Item>(ids.map(id => [id, { id, real: true, layer: layer.get(id)!, lane: laneOf.get(id)! }]))
  const links: Link[] = []
  for (const edge of edges) {
    const from = layer.get(edge.source)!, to = layer.get(edge.target)!
    const port = portFraction(byId.get(edge.source), edge.sourceHandle)
    const branch = !!edge.sourceHandle && edge.sourceHandle !== 'source-1' && edge.sourceHandle !== 'output'
    if (to <= from + 1) { links.push({ from: edge.source, to: edge.target, port, branch }); continue }
    let previous = edge.source
    for (let depth = from + 1; depth < to; depth++) {
      const waypoint = `\u0000${edge.id}\u0000${depth}`
      items.set(waypoint, { id: waypoint, real: false, layer: depth, lane: laneOf.get(edge.source)! })
      links.push({ from: previous, to: waypoint, port: previous === edge.source ? port : 0, branch: previous === edge.source && branch })
      previous = waypoint
    }
    links.push({ from: previous, to: edge.target, port: 0, branch: false })
  }
  const into = new Map<string, Link[]>([...items.keys()].map(id => [id, []]))
  const outOf = new Map<string, Link[]>([...items.keys()].map(id => [id, []]))
  for (const link of links) { into.get(link.to)!.push(link); outOf.get(link.from)!.push(link) }

  // 3. Order inside layers.
  const columns: string[][] = Array.from({ length: depthCount }, () => [])
  for (const item of items.values()) columns[item.layer].push(item.id)
  const rowOf = new Map<string, number>()
  columns.forEach(column => column.forEach((id, index) => rowOf.set(id, index)))
  // Outputs of one branching step always keep the order of its ports (true above false, routes in their listed order,
  // error last): the steps they lead to swap into that order within the rows they already hold.
  const keepPortOrder = (column: string[]) => {
    const bySource = new Map<string, Array<{ id: string; port: number }>>()
    for (const id of column) {
      const ins = into.get(id)!
      if (ins.length !== 1 || !ins[0].branch) continue
      const list = bySource.get(ins[0].from) ?? []
      list.push({ id, port: ins[0].port })
      bySource.set(ins[0].from, list)
    }
    for (const list of bySource.values()) {
      if (list.length < 2) continue
      const slots = list.map(item => column.indexOf(item.id)).sort((a, b) => a - b)
      const wanted = [...list].sort((a, b) => a.port - b.port)
      slots.forEach((slot, index) => { column[slot] = wanted[index].id })
    }
    column.forEach((id, index) => rowOf.set(id, index))
  }
  for (let sweep = 0; sweep < SWEEPS; sweep++) {
    const down = sweep % 2 === 0
    const order = down ? columns.map((_, i) => i) : columns.map((_, i) => columns.length - 1 - i)
    for (const depth of order) {
      const keyed = columns[depth].map((id, index) => {
        const neighbours = down
          ? into.get(id)!.map(link => rowOf.get(link.from)! + link.port * 0.9)
          : outOf.get(id)!.map(link => rowOf.get(link.to)! - link.port * 0.9)
        const key = neighbours.length ? neighbours.reduce((a, b) => a + b, 0) / neighbours.length : index
        return { id, index, key }
      })
      keyed.sort((a, b) => a.key - b.key || a.index - b.index)
      columns[depth] = keyed.map(item => item.id)
      keepPortOrder(columns[depth])
    }
  }

  for (const column of columns) keepPortOrder(column)

  // Greedy clean-up: swap two neighbours in a layer whenever that removes crossings with the layers on either side.
  // Where two lines leave one step, the port they leave from decides which is upper.
  const pos = (id: string, port = 0) => rowOf.get(id)! + port * 0.9
  const crossingsWith = (upper: string, lower: string) => {
    let count = 0
    for (const a of outOf.get(upper)!) for (const b of outOf.get(lower)!) if (pos(a.to) > pos(b.to)) count++
    for (const a of into.get(upper)!) for (const b of into.get(lower)!) if (pos(a.from, a.port) > pos(b.from, b.port)) count++
    return count
  }
  for (let round = 0, changed = true; changed && round < 12; round++) {
    changed = false
    for (const column of columns) {
      for (let index = 0; index + 1 < column.length; index++) {
        const [upper, lower] = [column[index], column[index + 1]]
        const [upperIn, lowerIn] = [into.get(upper)!, into.get(lower)!]
        if (upperIn.length === 1 && lowerIn.length === 1 && upperIn[0].branch && lowerIn[0].branch && upperIn[0].from === lowerIn[0].from && upperIn[0].port !== lowerIn[0].port) continue
        if (crossingsWith(lower, upper) < crossingsWith(upper, lower)) {
          column[index] = lower; column[index + 1] = upper
          rowOf.set(lower, index); rowOf.set(upper, index + 1)
          changed = true
        }
      }
    }
  }

  // Sizes: the card itself, and the room it needs including a sub-node row under it.
  const card = (id: string) => (items.get(id)!.real ? sizeOf(sizes, id) : { width: 0, height: 0 })
  const room = (id: string) => (items.get(id)!.real ? footprint.get(id) ?? sizeOf(sizes, id) : { width: 0, height: 0 })
  // Steps stacked in a layer sit on one even grid of rows, as tall as the tallest step needs, so parallel chains
  // stay on shared rows and never have to bend around a taller neighbour.
  const reals = [...items.values()].filter(item => item.real).map(item => item.id)
  const rowPitch = Math.max(ROW, ...reals.map(id => room(id).height - card(id).height / 2 + Math.max(...reals.map(other => card(other).height / 2)) + ROW_GAP))
  /** Smallest distance between the card centres of `upper` and `lower` stacked in one layer. */
  const separation = (upper: string, lower: string) => {
    const below = room(upper).height - card(upper).height / 2
    const above = card(lower).height / 2
    if (!items.get(upper)!.real || !items.get(lower)!.real) return below + above + WAYPOINT_GAP
    return rowPitch
  }

  // Column x positions: wide enough for the widest step or sub-node row in each layer.
  // Column x positions: a sub-node row can reach left and right of its card, so each gap is wide enough for the row
  // reaching right out of one layer plus the row reaching left out of the next.
  const reachLeft = (id: string) => (items.get(id)!.real ? footprint.get(id)?.left ?? 0 : 0)
  const reachRight = (id: string) => room(id).width - reachLeft(id)
  const maxLeft = columns.map(column => Math.max(0, ...column.map(reachLeft)))
  const maxRight = columns.map(column => Math.max(0, ...column.map(reachRight)))
  const pitch = columns.map((_, depth) => Math.max(COLUMN, maxRight[depth] + MIN_COLUMN_GAP + (maxLeft[depth + 1] ?? 0)))
  const columnX: number[] = []
  for (let depth = 0, x = X0 + (maxLeft[0] ?? 0); depth < depthCount; depth++) { columnX.push(x); x += pitch[depth] }

  // 4. Vertical positions, one lane at a time. `centre` is the vertical centre of each card.
  const lanes = [...new Set([...items.values()].map(item => item.lane))]
  const centre = new Map<string, number>()
  for (const lane of lanes) {
    const laneColumns = columns.map(column => column.filter(id => items.get(id)!.lane === lane))
    for (const column of laneColumns) {
      let y = 0
      column.forEach((id, index) => { if (index > 0) y += separation(column[index - 1], id); centre.set(id, y) })
    }
    const sameLane = (id: string) => items.get(id)!.lane === lane
    // The "main path" link between two items: the one plain (non-branch) connection out of a step into a step, and
    // the only connection into that step. Waypoints of a long connection chain to each other the same way.
    // Main-path items hold their line; branches, error routes and long connections move around them.
    const straightOut = (id: string) => {
      const out = outOf.get(id)!.filter(link => sameLane(link.to))
      if (!items.get(id)!.real) return out.length === 1 ? out[0] : null
      const plain = out.filter(link => !link.branch && items.get(link.to)!.real)
      return plain.length === 1 ? plain[0] : null
    }
    const straightIn = (id: string) => {
      const ins = into.get(id)!.filter(link => sameLane(link.from))
      if (!items.get(id)!.real) return ins.length === 1 ? ins[0] : null
      const real = ins.filter(link => items.get(link.from)!.real)
      return real.length === 1 && !real[0].branch ? real[0] : null
    }
    const MAIN = 1e6
    // Main-path chains: when two of them want the same spot, the longer chain keeps its line and the shorter one
    // (with everything feeding it) moves as a whole, so neither ends up bent. Equal chains: the upper one wins.
    const isMain = (link: Link | null) => !!link && straightOut(link.from) === link && straightIn(link.to) === link
    const chainOf = new Map<string, string>()
    const chainSize = new Map<string, number>()
    for (const column of laneColumns) for (const id of column) {
      const link = straightIn(id)
      const head = isMain(link) ? chainOf.get(link!.from) ?? link!.from : id
      chainOf.set(id, head)
      chainSize.set(head, (chainSize.get(head) ?? 0) + 1)
    }
    const priority = (id: string) => chainSize.get(chainOf.get(id) ?? id) ?? 1
    const align = (forward: boolean) => {
      const order = forward ? laneColumns.map((_, i) => i) : laneColumns.map((_, i) => laneColumns.length - 1 - i)
      for (const depth of order) {
        const column = laneColumns[depth]
        if (column.length === 0) continue
        const wanted = column.map(id => {
          const neighbours = (forward ? into.get(id)!.map(link => link.from) : outOf.get(id)!.map(link => link.to)).filter(sameLane)
          return neighbours.length ? neighbours.reduce((sum, n) => sum + centre.get(n)!, 0) / neighbours.length : centre.get(id)!
        })
        const main = column.map(id => isMain(forward ? straightIn(id) : straightOut(id)))
        const ranked = column.filter((_, index) => main[index])
          .sort((a, b) => priority(b) - priority(a) || column.indexOf(a) - column.indexOf(b))
        const weights = column.map((id, index) => {
          if (!main[index]) return 1
          const rank = Math.min(3, ranked.length - 1 - ranked.indexOf(id))
          return MAIN * 1e4 ** rank
        })
        const placed = packInOrder(wanted, column.slice(1).map((id, i) => separation(column[i], id)), weights)
        column.forEach((id, index) => centre.set(id, placed[index]))
      }
    }
    for (let pass = 0; pass < ALIGN_PASSES; pass++) { align(true); align(false) }
    align(true)
  }

  // 5. Stack lanes top to bottom in the order their steps already appear.
  const laneSpan = new Map<number, { top: number; bottom: number; mean: number }>()
  for (const lane of lanes) {
    const members = [...items.values()].filter(item => item.lane === lane)
    const top = Math.min(...members.map(item => centre.get(item.id)! - card(item.id).height / 2))
    const bottom = Math.max(...members.map(item => centre.get(item.id)! - card(item.id).height / 2 + room(item.id).height))
    const reals = members.filter(item => item.real)
    const mean = reals.length ? reals.reduce((sum, item) => sum + rowOf.get(item.id)!, 0) / reals.length : Infinity
    laneSpan.set(lane, { top, bottom, mean })
  }
  const laneOrder = [...lanes].sort((a, b) => (a === otherLane ? 1 : 0) - (b === otherLane ? 1 : 0) || laneSpan.get(a)!.mean - laneSpan.get(b)!.mean || a - b)
  const laneShift = new Map<number, number>()
  let cursor = Y0
  for (const lane of laneOrder) {
    const span = laneSpan.get(lane)!
    laneShift.set(lane, cursor - span.top)
    cursor += span.bottom - span.top + (lane === otherLane ? 0 : LANE_GAP)
  }

  const positions = new Map<string, { x: number; y: number }>()
  // A plain chain (every step has at most one way in and one way out) wraps like lines of text.
  const isChain = laneFrames.length === 0 && loopBack.size === 0 && links.length === edges.length
    && ids.every(id => (outgoing.get(id)?.length ?? 0) <= 1 && (indegree.get(id) ?? 0) <= 1)
    && columns.every(column => column.length <= 1)
  if (isChain && depthCount > MAX_LAYERS_PER_ROW) {
    const step = Math.max(...pitch)
    let top = Y0
    const bandTop: number[] = []
    for (let band = 0; band * MAX_LAYERS_PER_ROW < depthCount; band++) {
      bandTop.push(top)
      const band_ = columns.slice(band * MAX_LAYERS_PER_ROW, (band + 1) * MAX_LAYERS_PER_ROW).flat()
      top += Math.max(ROW, ...band_.map(id => room(id).height + ROW_GAP)) + BAND_GAP
    }
    for (const id of ids) {
      const depth = layer.get(id)!
      positions.set(id, { x: X0 + (depth % MAX_LAYERS_PER_ROW) * step, y: bandTop[Math.floor(depth / MAX_LAYERS_PER_ROW)] })
    }
  } else {
    for (const id of ids) {
      const item = items.get(id)!
      positions.set(id, { x: columnX[item.layer], y: Math.round(Math.round((centre.get(id)! + laneShift.get(item.lane)!) * 1000) / 1000 - card(id).height / 2) })
    }
  }
  const nodes = definition.nodes.map(node => ({ ...node, position: positions.get(node.id) || node.position }))

  // 7. Frames and notes.
  if (!definition.annotations?.length) return { ...definition, nodes }
  const nearest = (point: { x: number; y: number }) => {
    let best: { id: string; dx: number; dy: number } | null = null
    let bestDistance = Infinity
    for (const node of definition.nodes) {
      const size = sizeOf(sizes, node.id)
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
      // A frame wraps its steps together with the sub-node rows hanging under them.
      const members = nodes.filter(node => laneOf.get(node.id) === lane).map(node => {
        const reach = footprint.get(node.id)
        return reach
          ? { id: node.id, position: { x: node.position.x - (reach.left ?? 0), y: node.position.y }, width: reach.width, height: reach.height }
          : { id: node.id, position: node.position, ...sizes[node.id] }
      })
      const box = frameAround(members)
      return box ? { ...annotation, x: Math.round(box.x), y: Math.round(box.y), width: Math.round(box.width), height: Math.round(box.height) } : annotation
    }
    const anchor = nearest({ x: annotation.x + annotation.width / 2, y: annotation.y + annotation.height / 2 })
    if (!anchor) return annotation
    const moved = positions.get(anchor.id)!
    const size = sizeOf(sizes, anchor.id)
    return { ...annotation, x: Math.round(moved.x + size.width / 2 + anchor.dx - annotation.width / 2), y: Math.round(moved.y + size.height / 2 + anchor.dy - annotation.height / 2) }
  })
  return { ...definition, nodes, annotations }
}

/**
 * Places items that must stay in order and keep at least `gaps[i]` between item i and i+1, as close as possible to
 * where each wants to be (weighted least squares: a heavier item moves less). Pool-adjacent-violators on positions
 * shifted by the running gap total.
 */
export function packInOrder(wanted: number[], gaps: number[], weights: number[] = []): number[] {
  const offset: number[] = [0]
  for (let i = 0; i < gaps.length; i++) offset.push(offset[i] + gaps[i])
  const blocks: Array<{ sum: number; weight: number; count: number; start: number }> = []
  wanted.forEach((value, index) => {
    const weight = weights[index] ?? 1
    blocks.push({ sum: (value - offset[index]) * weight, weight, count: 1, start: index })
    while (blocks.length > 1) {
      const last = blocks[blocks.length - 1], prev = blocks[blocks.length - 2]
      if (prev.sum / prev.weight <= last.sum / last.weight) break
      prev.sum += last.sum; prev.weight += last.weight; prev.count += last.count
      blocks.pop()
    }
  })
  const out: number[] = []
  for (const block of blocks) for (let i = 0; i < block.count; i++) out.push(block.sum / block.weight + offset[block.start + i])
  return out
}
