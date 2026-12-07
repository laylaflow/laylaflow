import type { WorkflowAnnotation, WorkflowDefinition, WorkflowEdge, WorkflowNode } from '@/lib/types'
import { annotationsOf, frameAround, makeFrame } from '@/lib/annotations'
import { isSubNodeType, readAttachments } from '@/lib/sub-nodes'
import type { WorkflowTemplate } from '@/lib/template-helpers'
import { instantiateCanvasClipboard } from '@/lib/canvas-editing'
import { freeOffset } from '@/lib/snippets'
import { autoLayoutWorkflow } from '@/lib/auto-layout'

/** One thing a template needs from the user before it can run, and the steps it applies to. */
export interface TemplateSetupItem {
  kind: 'ai_key' | 'tool' | 'slack' | 'whatsapp' | 'integration' | 'gmail' | 'recipient' | 'url' | 'connector' | 'sub_workflow' | 'sheets' | 'spreadsheet' | 'github' | 'calendar' | 'zendesk'
  label: string
  nodeIds: string[]
}

const blank = (value: unknown) => typeof value !== 'string' || value.trim() === ''
const hasCredential = (data: Record<string, unknown>) => !blank(data.credentialId) || !blank(data.credential_id)

/** Steps whose model is a plugged-in Chat Model, so the step's own key is never used. */
export function stepsWithPluggedModel(definition: { nodes: WorkflowNode[]; edges?: WorkflowEdge[] }): Set<string> {
  if (!definition.edges?.length) return new Set()
  return new Set(readAttachments({ nodes: definition.nodes, edges: definition.edges }).valid.filter(item => item.port.handle === 'model').map(item => item.parent.id))
}

const RULES: Array<{ kind: TemplateSetupItem['kind']; label: string; applies: (node: WorkflowNode, pluggedModel: Set<string>) => boolean }> = [
  { kind: 'ai_key', label: 'AI provider key', applies: (n, plugged) => (n.type === 'ai_agent' && !plugged.has(n.id) && !hasCredential(n.data)) || (n.type === 'chat_model' && !hasCredential(n.data)) },
  { kind: 'tool', label: 'App connection for the AI\'s tool', applies: n => n.type === 'tool' && !hasCredential(n.data) },
  { kind: 'slack', label: 'Slack connection', applies: n => n.type === 'slack_message' && !hasCredential(n.data) },
  { kind: 'whatsapp', label: 'Twilio (WhatsApp) connection', applies: n => n.type === 'whatsapp_message' && !hasCredential(n.data) },
  { kind: 'integration', label: 'App connection', applies: n => (n.type === 'integration_action' || n.type === 'event_trigger') && !hasCredential(n.data) },
  { kind: 'gmail', label: 'Gmail connection', applies: n => n.type === 'gmail_send' && !hasCredential(n.data) },
  { kind: 'recipient', label: 'Email recipient', applies: n => n.type === 'gmail_send' && blank(n.data.to) },
  { kind: 'github', label: 'GitHub connection', applies: n => n.type === 'github' && !hasCredential(n.data) },
  { kind: 'zendesk', label: 'Zendesk connection and subdomain', applies: n => n.type === 'zendesk_ticket' && (!hasCredential(n.data) || blank(n.data.subdomain)) },
  { kind: 'calendar', label: 'Google Calendar connection', applies: n => n.type === 'calendar_event' && !hasCredential(n.data) },
  { kind: 'sheets', label: 'Google Sheets connection', applies: n => n.type === 'spreadsheet' && !hasCredential(n.data) },
  { kind: 'spreadsheet', label: 'Spreadsheet and range', applies: n => n.type === 'spreadsheet' && (blank(n.data.spreadsheet) || blank(n.data.range)) },
  { kind: 'url', label: 'Request URL', applies: n => n.type === 'http_request' && blank(n.data.url) },
  { kind: 'connector', label: 'Custom connector', applies: n => n.type === 'custom_connector' && (blank(n.data.connectorId) || blank(n.data.operation)) },
  { kind: 'sub_workflow', label: 'Sub-workflow', applies: n => n.type === 'sub_workflow' && blank(n.data.workflowId) },
]

/** What a freshly inserted template still needs from the user. Values that depend on the account, never guessed. */
export function templateSetup(definition: Pick<WorkflowDefinition, 'nodes'> & { edges?: WorkflowEdge[] }): TemplateSetupItem[] {
  const items: TemplateSetupItem[] = []
  const plugged = stepsWithPluggedModel(definition)
  for (const rule of RULES) {
    const nodeIds = definition.nodes.filter(n => rule.applies(n, plugged)).map(n => n.id)
    if (nodeIds.length) items.push({ kind: rule.kind, label: rule.label, nodeIds })
  }
  return items
}

/**
 * How big a template looks in the gallery: steps and the connections between them. Plugged-in Chat Models, Memories
 * and Tools belong to their step, so they are not counted as steps and do not crowd the step icons.
 */
export function catalogShape(definition: Pick<WorkflowDefinition, 'nodes' | 'edges'>) {
  const steps = definition.nodes.filter(node => !isSubNodeType(node.type))
  const ids = new Set(steps.map(node => node.id))
  return {
    nodeCount: steps.length,
    edgeCount: definition.edges.filter(edge => ids.has(edge.source) && ids.has(edge.target)).length,
    nodeTypes: steps.slice(0, 5).map(node => node.type as string),
  }
}

/** "Slack connection", "2 request URLs", "Google Sheets connection (3 steps)". */
export function describeSetupItem(item: TemplateSetupItem): string {
  const count = item.nodeIds.length
  if (count === 1) return item.label
  if (item.kind === 'url') return `${count} request URLs`
  if (item.kind === 'connector') return `${count} custom connectors`
  if (item.kind === 'tool') return `${count} app connections for tools`
  return `${item.label} (${count} steps)`
}

export interface CanvasContents { steps: number; notes: number }

export function canvasContents(definition: Pick<WorkflowDefinition, 'nodes' | 'annotations'>): CanvasContents {
  return { steps: definition.nodes.length, notes: definition.annotations?.length ?? 0 }
}

export const canvasHasContent = (definition: Pick<WorkflowDefinition, 'nodes' | 'annotations'>) => {
  const { steps, notes } = canvasContents(definition)
  return steps + notes > 0
}

/**
 * Replace everything with the template. Notes and groups described the old steps, so they go too.
 * The template is laid out with Tidy, so every template opens with straight lines and even branches whatever
 * positions it was saved with.
 */
export function replaceWithTemplate(template: WorkflowTemplate): WorkflowDefinition {
  return withFlowGroups(structuredClone(template.definition), template.name)
}

/** Space between one flow's group and the next. */
const FLOW_GAP = 120
/** Usual on-canvas size of a step card and a plug-in sub-node card before they are measured. */
const STEP_CARD = { width: 130, height: 130 }
const SUB_CARD = { width: 110, height: 96 }

/**
 * Lays a workflow out flow by flow and wraps each flow in its own titled group, the way a tidy canvas reads: every
 * set of connected steps (with its plug-in sub-nodes) is laid out on its own, groups are stacked top to bottom, and
 * each group is titled with the workflow name (one flow) or its first step's name (several flows). A workflow that
 * already has groups keeps them and is simply laid out.
 */
export function withFlowGroups(definition: WorkflowDefinition, title: string): WorkflowDefinition {
  if (definition.nodes.length === 0 || annotationsOf(definition).some(annotation => annotation.kind === 'group')) return autoLayoutWorkflow(definition)
  // Connected flows, following every connection in both directions.
  const flowOf = new Map(definition.nodes.map(node => [node.id, node.id]))
  const find = (id: string): string => { let root = id; while (flowOf.get(root) !== root) root = flowOf.get(root)!; flowOf.set(id, root); return root }
  for (const edge of definition.edges) if (flowOf.has(edge.source) && flowOf.has(edge.target)) flowOf.set(find(edge.source), find(edge.target))
  const flows = new Map<string, WorkflowNode[]>()
  for (const node of definition.nodes) { const root = find(node.id); flows.set(root, [...(flows.get(root) ?? []), node]) }

  const placed = new Map<string, WorkflowNode['position']>()
  const frames: WorkflowAnnotation[] = []
  let top = 80
  for (const members of flows.values()) {
    const ids = new Set(members.map(node => node.id))
    // Cards are not measured yet, so lay out with their usual on-canvas size; the canvas re-tidies once they are.
    const sizes = Object.fromEntries(members.map(node => [node.id, isSubNodeType(node.type) ? SUB_CARD : STEP_CARD]))
    const laid = autoLayoutWorkflow({ ...definition, nodes: members, edges: definition.edges.filter(edge => ids.has(edge.source) && ids.has(edge.target)), annotations: [] }, sizes)
    const box = frameAround(laid.nodes.map(node => ({ ...node, ...sizes[node.id] })))!
    const dx = 80 - box.x, dy = top - box.y
    for (const node of laid.nodes) placed.set(node.id, { x: node.position.x + dx, y: node.position.y + dy })
    const first = laid.nodes.find(node => !isSubNodeType(node.type) && !definition.edges.some(edge => edge.target === node.id)) ?? laid.nodes[0]
    const name = flows.size === 1 ? title : String((first.data as { label?: unknown })?.label || title)
    frames.push(makeFrame({ x: 80, y: top, width: box.width, height: box.height }, frames, name))
    top += box.height + FLOW_GAP
  }
  return {
    ...definition,
    nodes: definition.nodes.map(node => ({ ...node, position: placed.get(node.id) ?? node.position })),
    annotations: [...annotationsOf(definition), ...frames],
  }
}

/**
 * Place the template's steps below the existing ones, with fresh ids, leaving every existing step,
 * connection, note, group and variable as it is.
 */
export function addTemplateToCanvas(current: WorkflowDefinition, template: WorkflowTemplate): WorkflowDefinition {
  const fresh = autoLayoutWorkflow(structuredClone(template.definition))
  const lowest = current.nodes.reduce((max, node) => Math.max(max, node.position.y), 0)
  const xs = current.nodes.map(node => node.position.x)
  const centreX = xs.length ? (Math.min(...xs) + Math.max(...xs)) / 2 : 0
  const point = { x: centreX, y: current.nodes.length ? lowest + 260 : 0 }
  const cloned = instantiateCanvasClipboard({ nodes: fresh.nodes, edges: fresh.edges }, freeOffset(current.nodes, fresh.nodes, point))
  return { ...current, nodes: [...current.nodes, ...cloned.nodes], edges: [...current.edges, ...cloned.edges] }
}
