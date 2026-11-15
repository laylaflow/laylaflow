import type { WorkflowDefinition, WorkflowNode } from '@/lib/types'
import type { WorkflowTemplate } from '@/lib/template-helpers'
import { instantiateCanvasClipboard } from '@/lib/canvas-editing'
import { freeOffset } from '@/lib/snippets'

/** One thing a template needs from the user before it can run, and the steps it applies to. */
export interface TemplateSetupItem {
  kind: 'ai_key' | 'slack' | 'gmail' | 'recipient' | 'url' | 'connector' | 'sub_workflow' | 'sheets' | 'spreadsheet' | 'github' | 'calendar' | 'zendesk'
  label: string
  nodeIds: string[]
}

const blank = (value: unknown) => typeof value !== 'string' || value.trim() === ''

const RULES: Array<{ kind: TemplateSetupItem['kind']; label: string; applies: (node: WorkflowNode) => boolean }> = [
  { kind: 'ai_key', label: 'AI provider key', applies: n => n.type === 'ai_agent' && blank(n.data.credentialId) },
  { kind: 'slack', label: 'Slack connection', applies: n => n.type === 'slack_message' && blank(n.data.credentialId) },
  { kind: 'gmail', label: 'Gmail connection', applies: n => n.type === 'gmail_send' && blank(n.data.credentialId) },
  { kind: 'recipient', label: 'Email recipient', applies: n => n.type === 'gmail_send' && blank(n.data.to) },
  { kind: 'github', label: 'GitHub connection', applies: n => n.type === 'github' && blank(n.data.credentialId) },
  { kind: 'zendesk', label: 'Zendesk connection and subdomain', applies: n => n.type === 'zendesk_ticket' && (blank(n.data.credentialId) || blank(n.data.subdomain)) },
  { kind: 'calendar', label: 'Google Calendar connection', applies: n => n.type === 'calendar_event' && blank(n.data.credentialId) },
  { kind: 'sheets', label: 'Google Sheets connection', applies: n => n.type === 'spreadsheet' && blank(n.data.credentialId) },
  { kind: 'spreadsheet', label: 'Spreadsheet and range', applies: n => n.type === 'spreadsheet' && (blank(n.data.spreadsheet) || blank(n.data.range)) },
  { kind: 'url', label: 'Request URL', applies: n => n.type === 'http_request' && blank(n.data.url) },
  { kind: 'connector', label: 'Custom connector', applies: n => n.type === 'custom_connector' && (blank(n.data.connectorId) || blank(n.data.operation)) },
  { kind: 'sub_workflow', label: 'Sub-workflow', applies: n => n.type === 'sub_workflow' && blank(n.data.workflowId) },
]

/** What a freshly inserted template still needs from the user. Values that depend on the account, never guessed. */
export function templateSetup(definition: Pick<WorkflowDefinition, 'nodes'>): TemplateSetupItem[] {
  const items: TemplateSetupItem[] = []
  for (const rule of RULES) {
    const nodeIds = definition.nodes.filter(rule.applies).map(n => n.id)
    if (nodeIds.length) items.push({ kind: rule.kind, label: rule.label, nodeIds })
  }
  return items
}

/** "Slack connection", "2 request URLs", "Google Sheets connection (3 steps)". */
export function describeSetupItem(item: TemplateSetupItem): string {
  const count = item.nodeIds.length
  if (count === 1) return item.label
  if (item.kind === 'url') return `${count} request URLs`
  if (item.kind === 'connector') return `${count} custom connectors`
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

/** Replace everything with the template. Notes and groups described the old steps, so they go too. */
export function replaceWithTemplate(template: WorkflowTemplate): WorkflowDefinition {
  return structuredClone(template.definition)
}

/**
 * Place the template's steps below the existing ones, with fresh ids, leaving every existing step,
 * connection, note, group and variable as it is.
 */
export function addTemplateToCanvas(current: WorkflowDefinition, template: WorkflowTemplate): WorkflowDefinition {
  const fresh = structuredClone(template.definition)
  const lowest = current.nodes.reduce((max, node) => Math.max(max, node.position.y), 0)
  const xs = current.nodes.map(node => node.position.x)
  const centreX = xs.length ? (Math.min(...xs) + Math.max(...xs)) / 2 : 0
  const point = { x: centreX, y: current.nodes.length ? lowest + 260 : 0 }
  const cloned = instantiateCanvasClipboard({ nodes: fresh.nodes, edges: fresh.edges }, freeOffset(current.nodes, fresh.nodes, point))
  return { ...current, nodes: [...current.nodes, ...cloned.nodes], edges: [...current.edges, ...cloned.edges] }
}
