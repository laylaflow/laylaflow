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
    ? membersOfFrame(target, definition.nodes.map(n => ({ id: n.id, position: n.position, ...sizes[n.id] })))
    : [])
  const nodes: WorkflowNode[] = carried.size === 0 ? definition.nodes : definition.nodes.map(n => carried.has(n.id) ? { ...n, position: { x: n.position.x + dx, y: n.position.y + dy } } : n)
  return {
    ...withAnnotations(definition, annotationsOf(definition).map(a => a.id === id ? { ...a, x: Math.round(a.x + dx), y: Math.round(a.y + dy) } : a)),
    nodes,
  }
}
