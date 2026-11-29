/**
 * Sticky notes and group frames for the canvas.
 *
 * Annotations live in `definition.annotations`, a list that is separate from
 * `nodes`. They are never steps: the engine, the validator, run counts and the
 * failure simulator only read nodes and edges, so an annotation cannot change
 * or break a run.
 *
 * Pure functions, unit-testable without a UI.
 */

import type { WorkflowAnnotation, WorkflowDefinition, WorkflowNode } from '@/lib/types'

export const ANNOTATION_COLORS = ['yellow', 'blue', 'green', 'pink', 'violet', 'slate'] as const
export type AnnotationColor = (typeof ANNOTATION_COLORS)[number]

export const MAX_ANNOTATIONS = 200
export const MAX_ANNOTATION_TEXT = 2000
export const MIN_NOTE = { width: 140, height: 90 }
export const MIN_FRAME = { width: 200, height: 140 }
/** Size assumed for a step that React Flow has not measured yet. */
export const DEFAULT_NODE_SIZE = { width: 200, height: 64 }
const FRAME_PADDING = 40
const FRAME_TITLE_ROOM = 28

export interface NodeBox { id: string; position: { x: number; y: number }; width?: number; height?: number }

export function annotationsOf(definition: WorkflowDefinition): WorkflowAnnotation[] {
  return Array.isArray(definition.annotations) ? definition.annotations : []
}

export function nextColor(existing: readonly WorkflowAnnotation[], kind: WorkflowAnnotation['kind']): AnnotationColor {
  const used = existing.filter(a => a.kind === kind).length
  const palette = kind === 'note' ? ANNOTATION_COLORS : (['blue', 'green', 'violet', 'pink', 'yellow', 'slate'] as const)
  return palette[used % palette.length]
}

export function cycleColor(color: string): AnnotationColor {
  const index = ANNOTATION_COLORS.indexOf(color as AnnotationColor)
  return ANNOTATION_COLORS[(index + 1) % ANNOTATION_COLORS.length]
}

export function clampText(text: string): string {
  return text.length > MAX_ANNOTATION_TEXT ? text.slice(0, MAX_ANNOTATION_TEXT) : text
}

export function makeNote(at: { x: number; y: number }, existing: readonly WorkflowAnnotation[]): WorkflowAnnotation {
  return { id: `note-${crypto.randomUUID()}`, kind: 'note', x: Math.round(at.x), y: Math.round(at.y), width: 220, height: 130, text: '', color: nextColor(existing, 'note') }
}

export function makeFrame(box: { x: number; y: number; width: number; height: number }, existing: readonly WorkflowAnnotation[], title = 'Group'): WorkflowAnnotation {
  return {
    id: `group-${crypto.randomUUID()}`, kind: 'group',
    x: Math.round(box.x), y: Math.round(box.y),
    width: Math.max(MIN_FRAME.width, Math.round(box.width)), height: Math.max(MIN_FRAME.height, Math.round(box.height)),
    text: title, color: nextColor(existing, 'group'),
  }
}

function sizeOf(node: NodeBox) {
  return { width: node.width && node.width > 0 ? node.width : DEFAULT_NODE_SIZE.width, height: node.height && node.height > 0 ? node.height : DEFAULT_NODE_SIZE.height }
}

/** A frame that wraps the given steps with padding and room for its title. Null when there are none. */
export function frameAround(nodes: readonly NodeBox[]): { x: number; y: number; width: number; height: number } | null {
  if (nodes.length === 0) return null
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  for (const node of nodes) {
    const { width, height } = sizeOf(node)
    minX = Math.min(minX, node.position.x); minY = Math.min(minY, node.position.y)
    maxX = Math.max(maxX, node.position.x + width); maxY = Math.max(maxY, node.position.y + height)
  }
  return { x: minX - FRAME_PADDING, y: minY - FRAME_PADDING - FRAME_TITLE_ROOM, width: maxX - minX + FRAME_PADDING * 2, height: maxY - minY + FRAME_PADDING * 2 + FRAME_TITLE_ROOM }
}

/** Ids of the steps whose centre lies inside the frame. These are the steps a frame carries when dragged. */
export function membersOfFrame(frame: Pick<WorkflowAnnotation, 'x' | 'y' | 'width' | 'height'>, nodes: readonly NodeBox[]): string[] {
  return nodes.filter(node => {
    const { width, height } = sizeOf(node)
    const cx = node.position.x + width / 2, cy = node.position.y + height / 2
    return cx >= frame.x && cx <= frame.x + frame.width && cy >= frame.y && cy <= frame.y + frame.height
  }).map(node => node.id)
}

function withAnnotations(definition: WorkflowDefinition, list: WorkflowAnnotation[]): WorkflowDefinition {
  return { ...definition, annotations: list }
}

export function addAnnotation(definition: WorkflowDefinition, annotation: WorkflowAnnotation): WorkflowDefinition {
  const list = annotationsOf(definition)
  if (list.length >= MAX_ANNOTATIONS) return definition
  return withAnnotations(definition, [...list, annotation])
}

export function updateAnnotation(definition: WorkflowDefinition, id: string, patch: Partial<Omit<WorkflowAnnotation, 'id' | 'kind'>>): WorkflowDefinition {
  const clean: typeof patch = { ...patch }
  if (typeof clean.text === 'string') clean.text = clampText(clean.text)
  return withAnnotations(definition, annotationsOf(definition).map(a => {
    if (a.id !== id) return a
    const min = a.kind === 'note' ? MIN_NOTE : MIN_FRAME
    const next = { ...a, ...clean }
    next.width = Math.max(min.width, Math.round(next.width))
    next.height = Math.max(min.height, Math.round(next.height))
    return next
  }))
}

export function removeAnnotation(definition: WorkflowDefinition, id: string): WorkflowDefinition {
  return withAnnotations(definition, annotationsOf(definition).filter(a => a.id !== id))
}

/**
 * Move a frame by (dx, dy). A group frame carries the steps whose centre is
 * inside it; a note moves alone. Everything else is left untouched.
 */
export function moveAnnotation(definition: WorkflowDefinition, id: string, dx: number, dy: number, sizes: Record<string, { width?: number; height?: number }> = {}): WorkflowDefinition {
  const target = annotationsOf(definition).find(a => a.id === id)
  if (!target) return definition
  const carried = new Set(target.kind === 'group'
    ? carriedMembers(target, definition.nodes.map(n => ({ id: n.id, position: n.position, ...sizes[n.id] })))
    : [])
  const nodes: WorkflowNode[] = carried.size === 0 ? definition.nodes : definition.nodes.map(n => carried.has(n.id) ? { ...n, position: { x: n.position.x + dx, y: n.position.y + dy } } : n)
  return {
    ...withAnnotations(definition, annotationsOf(definition).map(a => a.id === id ? { ...a, x: Math.round(a.x + dx), y: Math.round(a.y + dy) } : a)),
    nodes,
  }
}


// ── Folding a group ────────────────────────────────────────────────────────────────────────────
// Folding is a view setting. The steps stay in the workflow and run exactly as before; they are only hidden on
// the canvas, and the group draws as a small pill. The members are remembered when it is folded so hiding does not
// depend on measuring steps that are no longer on screen.

export const COLLAPSED_PILL = { width: 188, height: 34 }

/** The steps a group carries: the remembered ones while folded, otherwise the steps whose centre is inside it. */
export function carriedMembers(group: WorkflowAnnotation, nodes: readonly NodeBox[]): string[] {
  if (group.collapsed && Array.isArray(group.members)) {
    const present = new Set(nodes.map(node => node.id))
    return group.members.filter(id => present.has(id))
  }
  return membersOfFrame(group, nodes)
}

export function collapseGroup(definition: WorkflowDefinition, id: string, sizes: Record<string, { width?: number; height?: number }> = {}): WorkflowDefinition {
  const target = annotationsOf(definition).find(a => a.id === id && a.kind === 'group')
  if (!target) return definition
  const members = membersOfFrame(target, definition.nodes.map(n => ({ id: n.id, position: n.position, ...sizes[n.id] })))
  if (members.length === 0) return definition
  return updateAnnotation(definition, id, { collapsed: true, members })
}

export function expandGroup(definition: WorkflowDefinition, id: string): WorkflowDefinition {
  const target = annotationsOf(definition).find(a => a.id === id && a.kind === 'group')
  if (!target) return definition
  const { collapsed: _collapsed, members: _members, ...rest } = target
  return withAnnotations(definition, annotationsOf(definition).map(a => (a.id === id ? rest : a)))
}

/** Ids of the steps hidden because a folded group holds them. */
export function hiddenNodeIds(definition: WorkflowDefinition): Set<string> {
  const hidden = new Set<string>()
  const present = new Set(definition.nodes.map(node => node.id))
  for (const group of annotationsOf(definition)) {
    if (group.kind !== 'group' || !group.collapsed || !Array.isArray(group.members)) continue
    for (const id of group.members) if (present.has(id)) hidden.add(id)
  }
  return hidden
}

export interface Bridge { key: string; from: { x: number; y: number }; to: { x: number; y: number } }

/** Lines that keep a folded group connected on screen: from outside steps into the pill, and from the pill out. */
export function bridgesForFolded(definition: WorkflowDefinition, sizes: Record<string, { width?: number; height?: number }> = {}): Bridge[] {
  const hidden = hiddenNodeIds(definition)
  const byId = new Map(definition.nodes.map(node => [node.id, node]))
  const out: Bridge[] = []
  const seen = new Set<string>()
  for (const group of annotationsOf(definition)) {
    if (group.kind !== 'group' || !group.collapsed || !Array.isArray(group.members)) continue
    const inside = new Set(group.members)
    const pillMid = group.y + COLLAPSED_PILL.height / 2
    for (const edge of definition.edges) {
      const sourceIn = inside.has(edge.source), targetIn = inside.has(edge.target)
      if (sourceIn === targetIn) continue
      const other = byId.get(sourceIn ? edge.target : edge.source)
      if (!other || hidden.has(other.id)) continue
      const box = sizeOf({ id: other.id, position: other.position, ...sizes[other.id] })
      const key = `${group.id}:${sourceIn ? 'out' : 'in'}:${other.id}`
      if (seen.has(key)) continue
      seen.add(key)
      out.push(sourceIn
        ? { key, from: { x: group.x + COLLAPSED_PILL.width, y: pillMid }, to: { x: other.position.x, y: other.position.y + box.height / 2 } }
        : { key, from: { x: other.position.x + box.width, y: other.position.y + box.height / 2 }, to: { x: group.x, y: pillMid } })
    }
  }
  return out
}
