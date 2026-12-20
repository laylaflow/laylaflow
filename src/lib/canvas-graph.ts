import type { NodeTypeConfig, WorkflowDefinition, WorkflowEdge } from './types'
import { getNodeTypeConfig } from './node-config'
import { isSubNodeType, validateAttachmentConnection } from './sub-nodes'
import { isLoopSourceHandle, rejectedPortBlockReason } from './loop-edges'
import { exposesErrorPort } from './error-edge'
import { NATIVE_TRIGGER_TYPES } from './native-trigger-types'

export interface CanvasConnectionCandidate {
  source: string | null
  target: string | null
  sourceHandle?: string | null
  targetHandle?: string | null
}

const TRIGGER_TYPES = new Set(['trigger', 'webhook_trigger', 'manual_trigger', 'schedule_trigger', 'event_trigger', 'conversation_trigger', ...NATIVE_TRIGGER_TYPES])

/** Triggers start a workflow, so nothing can connect into them. */
export function isTriggerNodeType(type: string): boolean {
  return TRIGGER_TYPES.has(type)
}

/** Resolve untrusted drag payloads against the canonical node catalog. */
export function resolveCanvasDropConfig(raw: string): NodeTypeConfig | null {
  if (!raw || raw.length > 16_384) return null
  try {
    const payload: unknown = JSON.parse(raw)
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null
    const type = (payload as Record<string, unknown>).type
    if (typeof type !== 'string') return null
    const config = getNodeTypeConfig(type)
    if (!config || config.hidden) return null
    return config
  } catch {
    return null
  }
}

function reaches(definition: WorkflowDefinition, from: string, target: string): boolean {
  const adjacency = new Map<string, string[]>()
  for (const node of definition.nodes) adjacency.set(node.id, [])
  for (const edge of definition.edges) adjacency.get(edge.source)?.push(edge.target)
  const visited = new Set<string>()
  const stack = [from]
  while (stack.length) {
    const current = stack.pop()!
    if (current === target) return true
    if (visited.has(current)) continue
    visited.add(current)
    stack.push(...(adjacency.get(current) || []))
  }
  return false
}

/** Return a human-readable reason when a canvas edge must be rejected. */
export function validateCanvasConnection(
  candidate: CanvasConnectionCandidate,
  definition: WorkflowDefinition,
): string | null {
  const { source, target, sourceHandle, targetHandle } = candidate
  if (!source || !target) return 'Choose both a source and a target node.'
  if (source === target) return 'A node cannot connect to itself.'

  const sourceNode = definition.nodes.find(node => node.id === source)
  const targetNode = definition.nodes.find(node => node.id === target)
  if (!sourceNode || !targetNode) return 'The connection references a node that no longer exists.'
  if (TRIGGER_TYPES.has(targetNode.type)) return 'Trigger nodes cannot have incoming connections.'
  const attachmentIssue = validateAttachmentConnection(candidate, definition)
  if (attachmentIssue) return attachmentIssue
  if (isSubNodeType(sourceNode.type)) {
    // A plug-in is not part of the step flow, so it can neither repeat an existing connection nor form a cycle.
    const repeated = definition.edges.some(edge => edge.source === source && edge.target === target && edge.targetHandle === targetHandle)
    return repeated ? 'That sub-node is already plugged in there.' : null
  }

  if (sourceNode.type === 'condition' && sourceHandle !== 'true' && sourceHandle !== 'false') {
    return 'Choose the true or false output on the condition node.'
  }
  if (sourceNode.type === 'router') {
    const routes = String(sourceNode.data.routes || 'primary,secondary')
      .split(',').map(route => route.trim()).filter(Boolean)
    if (!sourceHandle || !routes.includes(sourceHandle)) {
      return `Choose a configured router output (${routes.join(', ')}).`
    }
  }
  // Decision ports: the rejected output exists on Human Approval steps only,
  // and the error output belongs to steps that opted into "Continue on Error"
  // capable types (the handle itself only renders when the setting is on).
  if (sourceHandle === 'rejected') {
    const portIssue = rejectedPortBlockReason(sourceNode.type)
    if (portIssue) return portIssue
  }
  if (sourceHandle === 'error' && !exposesErrorPort(sourceNode.type, sourceNode.data)) {
    return 'This step has no error output. Turn on "Continue on Error" on an AI, HTTP or integration step to get one.'
  }
  if (targetHandle && !['target-1', 'target-2'].includes(targetHandle)) {
    return 'The target input handle is not supported.'
  }

  const duplicate = definition.edges.some(edge =>
    edge.source === source && edge.target === target &&
    (edge.sourceHandle || null) === (sourceHandle || null) &&
    (edge.targetHandle || null) === (targetHandle || null)
  )
  if (duplicate) return 'That connection already exists.'
  // A revision-loop edge (a `rejected` or `retry` decision port) may travel
  // backwards: the DAG validator and the runtime cap its repetitions per
  // node, so a backward decision edge is a feature, not a cycle error.
  if (!isLoopSourceHandle(sourceHandle) && reaches(definition, target, source)) return 'This connection would create a cycle. LaylaFlow workflows must be acyclic.'
  return null
}

/** Webhook ingress currently exposes POST /api/webhooks/{path}; paths are one safe segment. */
export function validateWebhookNodePath(path: unknown): string | null {
  if (typeof path !== 'string' || path.trim().length === 0) return 'Webhook path is required.'
  const normalized = path.trim()
  if (normalized.length > 200) return 'Webhook path must be 200 characters or fewer.'
  if (!/^[a-zA-Z0-9_-]+$/.test(normalized)) {
    return 'Use one path segment containing only letters, numbers, hyphens, and underscores (no leading slash). '
  }
  return null
}

/** State React Flow keeps per node that the persisted workflow does not store. */
interface FlowNodeState {
  id: string
  selected?: boolean
  measured?: { width?: number; height?: number }
  width?: number
  height?: number
}

/**
 * Rebuild React Flow nodes from the persisted workflow while keeping what only
 * React Flow knows: which nodes are selected and their measured size.
 *
 * The store is the source of truth for position, type and data, so every store
 * change (a drag stop, a property-panel keystroke, a paste) re-derives the
 * nodes. Replacing them wholesale dropped the selection each time, so a
 * multi-selection vanished as soon as the nodes were moved or edited.
 * Nodes that did not exist before are returned as given.
 */
export function preserveFlowNodeState<T extends FlowNodeState>(current: readonly T[], next: readonly T[]): T[] {
  const previous = new Map(current.map(node => [node.id, node]))
  return next.map(node => {
    const prior = previous.get(node.id)
    if (!prior) return node
    const carried: Partial<FlowNodeState> = {}
    if (prior.selected !== undefined) carried.selected = prior.selected
    if (prior.measured !== undefined) carried.measured = prior.measured
    if (prior.width !== undefined) carried.width = prior.width
    if (prior.height !== undefined) carried.height = prior.height
    return { ...node, ...carried }
  })
}

/**
 * The node the property panel should edit for a given React Flow selection:
 * the single selected node, or none when zero or several are selected.
 */
export function propertyPanelNodeId(selectedNodeIds: readonly string[]): string | null {
  return selectedNodeIds.length === 1 ? selectedNodeIds[0] : null
}

/** Approximate footprint of a node in flow units, used to keep new nodes from landing on top of others. */
export const CANVAS_NODE_FOOTPRINT = { width: 260, height: 110 } as const

/**
 * The free position nearest to `desired` (on a grid one node footprint apart)
 * that does not overlap any existing node. The search is bounded; if every
 * nearby spot is taken the desired spot is returned unchanged.
 */
export function findFreeNodePosition(
  nodes: ReadonlyArray<{ position: { x: number; y: number } }>,
  desired: { x: number; y: number },
): { x: number; y: number } {
  const { width, height } = CANVAS_NODE_FOOTPRINT
  const overlaps = (x: number, y: number) => nodes.some(node =>
    Math.abs(node.position.x - x) < width && Math.abs(node.position.y - y) < height)
  const offsets: Array<{ dx: number; dy: number }> = []
  for (let dy = -4; dy <= 4; dy += 1) for (let dx = -4; dx <= 4; dx += 1) offsets.push({ dx, dy })
  // Nearest first; ties prefer right then down, the direction a workflow reads.
  offsets.sort((a, b) => (a.dx * width) ** 2 + (a.dy * height) ** 2 - ((b.dx * width) ** 2 + (b.dy * height) ** 2) || b.dx - a.dx || b.dy - a.dy)
  for (const { dx, dy } of offsets) {
    const x = desired.x + dx * width, y = desired.y + dy * height
    if (!overlaps(x, y)) return { x, y }
  }
  return desired
}

/**
 * Moving one end of an existing connection to another step. The edge keeps its id and label; the new ends are checked
 * against every rule for a new connection, with the old edge taken out first so it cannot count as a duplicate of itself.
 */
export function reconnectedEdge(
  definition: WorkflowDefinition,
  edgeId: string,
  next: CanvasConnectionCandidate,
): { edge: WorkflowEdge } | { reason: string } {
  const old = definition.edges.find(edge => edge.id === edgeId)
  if (!old) return { reason: 'That connection no longer exists.' }
  const without: WorkflowDefinition = { ...definition, edges: definition.edges.filter(edge => edge.id !== edgeId) }
  const reason = validateCanvasConnection(next, without)
  if (reason) return { reason }
  return {
    edge: {
      ...old,
      source: next.source as string,
      target: next.target as string,
      sourceHandle: next.sourceHandle || undefined,
      targetHandle: next.targetHandle || undefined,
    },
  }
}

/**
 * Whether letting go of a dragged connection should open the "pick the next step" menu. Only a connection started from a
 * step's output port and dropped on empty canvas does; a plug-in port, an input port, or a drop on a step does not.
 */
export function offersNextStepOnDrop(state: {
  isValid?: boolean | null
  toNode?: { id: string } | null
  fromNode?: { type?: string } | null
  fromHandle?: { type?: string | null; id?: string | null } | null
}): boolean {
  if (state.isValid || state.toNode) return false
  if (!state.fromNode || !state.fromHandle || state.fromHandle.type !== 'source') return false
  if (isSubNodeType(String(state.fromNode.type))) return false
  return Boolean(state.fromHandle.id)
}
