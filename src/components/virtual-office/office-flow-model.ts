// Pure model for the Office Node Studio: node catalog, defaults and
// definition <-> flow conversions. No React here, so every export is
// unit-testable without a renderer.

import type { Edge, Node } from '@xyflow/react'

export type OfficeNodeType =
  | 'manual_trigger' | 'schedule_trigger' | 'webhook_trigger' | 'event_trigger' | 'rss_trigger'
  | 'ai_agent' | 'ai_assistant' | 'classifier' | 'http_request' | 'app_action'
  | 'condition' | 'decision' | 'switch' | 'loop'
  | 'transform' | 'filter' | 'store' | 'retrieve'
  | 'approval' | 'assignment' | 'notification' | 'email' | 'output' | 'report' | 'external_api_response'
export type DefinitionNode = { id: string; type: OfficeNodeType; label: string; config: Record<string, unknown>; position?: { x: number; y: number } }
export type DefinitionEdge = { id: string; source: string; target: string; sourcePort?: string; targetPort?: string }
export type OfficeDefinition = { nodes: DefinitionNode[]; edges: DefinitionEdge[] }
export type OfficeWorkflowSummary = {
  id: string; name: string; description: string; version: number
  status: 'draft' | 'active' | 'archived'
  definition: OfficeDefinition
  updated_at: string
}
export type OfficeNotification = { id: string; title: string; message: string; severity: 'info' | 'success' | 'warning' | 'error'; run_id: string; created_at: string }
export type OfficeRun = {
  id: string; status: string; trigger_type: string; error_code: string | null
  error_message: string | null; created_at: string; finished_at: string | null; attempt: number
}
export type Approval = { id: string; run_id: string; node_id: string; title: string; message: string; created_at: string }
export type OfficeRunStep = {
  node_id: string; node_type: string; position: number; status: string
  input: Record<string, unknown>; output: unknown
  error_code: string | null; error_message: string | null
  started_at: string; finished_at: string | null
}
export type OfficeRunDetail = { run: OfficeRun; steps: OfficeRunStep[] }
export type OfficeAgentRole = { id: string; name: string; roleType: string; status: string }
export type OfficeCredential = { id: string; project_id: string; integration_id: string; name: string; auth_type: string; is_valid: boolean }
export type OfficeProject = { id: string; name: string }
export type CatalogField = { name: string; label: string; type?: string; required?: boolean }
export type CatalogApp = { key: string; name: string; operations: Array<{ key: string; name: string; inputs: CatalogField[] }> }
export type OfficeMember = { userId: string | null; email: string; displayName: string; role: string; status: string }

export type FlowData = { label: string; officeType: OfficeNodeType; config: Record<string, unknown>; executionStatus?: string }
export type FlowNode = Node<FlowData, 'officeStep'>

export const PALETTE: Array<{ type: OfficeNodeType; label: string; group: string }> = [
  { type: 'manual_trigger', label: 'Manual trigger', group: 'Triggers' },
  { type: 'schedule_trigger', label: 'Schedule trigger', group: 'Triggers' },
  { type: 'webhook_trigger', label: 'Webhook trigger', group: 'Triggers' },
  { type: 'event_trigger', label: 'Event trigger', group: 'Triggers' },
  { type: 'rss_trigger', label: 'RSS feed trigger', group: 'Triggers' },
  { type: 'ai_agent', label: 'AI employee', group: 'AI' },
  { type: 'ai_assistant', label: 'AI assistant', group: 'AI' },
  { type: 'classifier', label: 'AI classifier', group: 'AI' },
  { type: 'http_request', label: 'HTTP request', group: 'HTTP' },
  { type: 'app_action', label: 'App action', group: 'Apps' },
  { type: 'condition', label: 'If / else', group: 'Logic' },
  { type: 'decision', label: 'Decision', group: 'Logic' },
  { type: 'switch', label: 'Switch / route', group: 'Logic' },
  { type: 'loop', label: 'Loop over items', group: 'Logic' },
  { type: 'transform', label: 'Transform data', group: 'Data' },
  { type: 'filter', label: 'Filter array', group: 'Data' },
  { type: 'store', label: 'Store value', group: 'Data' },
  { type: 'retrieve', label: 'Retrieve value', group: 'Data' },
  { type: 'approval', label: 'Human approval', group: 'Human' },
  { type: 'assignment', label: 'Assign task', group: 'Human' },
  { type: 'notification', label: 'Notification', group: 'Human' },
  { type: 'email', label: 'Send email', group: 'HTTP' },
  { type: 'output', label: 'Workflow output', group: 'Output' },
  { type: 'report', label: 'Generate report', group: 'Output' },
  { type: 'external_api_response', label: 'External API response', group: 'Output' },
]

export const NODE_COLORS: Record<OfficeNodeType, string> = {
  manual_trigger: 'border-emerald-400/50 bg-emerald-400/10',
  schedule_trigger: 'border-emerald-400/50 bg-emerald-400/10',
  webhook_trigger: 'border-emerald-400/50 bg-emerald-400/10',
  event_trigger: 'border-emerald-400/50 bg-emerald-400/10',
  rss_trigger: 'border-emerald-400/50 bg-emerald-400/10',
  ai_agent: 'border-violet-400/60 bg-violet-400/10',
  ai_assistant: 'border-violet-400/60 bg-violet-400/10',
  classifier: 'border-fuchsia-400/60 bg-fuchsia-400/10',
  http_request: 'border-cyan-400/60 bg-cyan-400/10',
  app_action: 'border-teal-400/60 bg-teal-400/10',
  condition: 'border-amber-400/60 bg-amber-400/10',
  decision: 'border-amber-400/60 bg-amber-400/10',
  switch: 'border-amber-400/60 bg-amber-400/10',
  loop: 'border-amber-400/60 bg-amber-400/10',
  transform: 'border-sky-400/60 bg-sky-400/10',
  filter: 'border-sky-400/60 bg-sky-400/10',
  store: 'border-sky-400/60 bg-sky-400/10',
  retrieve: 'border-sky-400/60 bg-sky-400/10',
  approval: 'border-orange-400/60 bg-orange-400/10',
  assignment: 'border-orange-400/60 bg-orange-400/10',
  notification: 'border-orange-400/60 bg-orange-400/10',
  email: 'border-cyan-400/60 bg-cyan-400/10',
  output: 'border-slate-400/50 bg-slate-400/10',
  report: 'border-slate-400/50 bg-slate-400/10',
  external_api_response: 'border-slate-400/50 bg-slate-400/10',
}

export function defaultConfig(type: OfficeNodeType): Record<string, unknown> {
  switch (type) {
    case 'schedule_trigger': return { cron: '0 9 * * 1-5', timezone: 'Africa/Lagos' }
    case 'event_trigger': return { eventName: 'customer.created' }
    case 'rss_trigger': return { feedUrl: 'https://example.com/feed.xml', intervalMinutes: 60 }
    case 'ai_agent': return { roleId: '', task: '{{ trigger.task }}' }
    case 'ai_assistant': return { roleId: '', task: '{{ trigger.task }}', temperature: 0.3 }
    case 'classifier': return { roleId: '', rules: [{ label: 'sales', condition: { value: '{{ trigger.intent }}', operator: 'equals', compareTo: 'sales' } }, { label: 'support', condition: { value: '{{ trigger.intent }}', operator: 'equals', compareTo: 'support' } }], defaultLabel: 'other' }
    case 'http_request': return { method: 'GET', url: 'https://api.example.com/resource', timeoutMs: 15000, retryAttempts: 3 }
    case 'app_action': return { projectId: '', credentialId: '', integration: '', operation: '', input: {} }
    case 'condition':
    case 'decision': return { value: '{{ trigger.status }}', operator: 'equals', compareTo: 'approved' }
    case 'switch': return { value: '{{ trigger.status }}', cases: [{ label: 'Approved', value: 'approved' }, { label: 'Rejected', value: 'rejected' }] }
    case 'loop': return { items: '{{ trigger.items }}', mapping: { value: '{{ loop.item }}', index: '{{ loop.index }}' } }
    case 'transform': return { mapping: { source: '{{ trigger.source }}' } }
    case 'filter': return { items: '{{ trigger.items }}', valuePath: 'status', operator: 'equals', compareTo: 'active' }
    case 'store': return { key: 'customer:{{ trigger.customerId }}', value: '{{ trigger }}' }
    case 'retrieve': return { key: 'customer:{{ trigger.customerId }}' }
    case 'approval': return { title: 'Approval required', message: 'Review this action before it continues.' }
    case 'assignment': return { assignedToUserId: '', title: 'Follow up with customer', description: '{{ trigger.summary }}' }
    case 'notification': return { message: 'Office task completed' }
    case 'email': return { provider: 'resend', projectId: '', credentialId: '', from: '', to: '{{ trigger.email }}', subject: 'Your enquiry', text: '{{ trigger.message }}' }
    case 'output': return { value: '{{ trigger }}' }
    case 'report': return { title: 'Office report', format: 'markdown', body: '## Summary\n\n{{ trigger.summary }}' }
    case 'external_api_response': return { status: 200, body: '{{ nodes.http_request }}', headers: { 'content-type': 'application/json' } }
    default: return {}
  }
}

export function toFlowNodes(definition: OfficeDefinition): FlowNode[] {
  return definition.nodes.map((node, index) => ({
    id: node.id,
    type: 'officeStep',
    position: node.position || { x: 80 + (index % 3) * 280, y: 80 + Math.floor(index / 3) * 180 },
    data: { label: node.label, officeType: node.type, config: node.config || {} },
  }))
}

export function toFlowEdges(definition: OfficeDefinition): Edge[] {
  return definition.edges.map(edge => ({
    id: edge.id, source: edge.source, target: edge.target,
    sourceHandle: edge.sourcePort, targetHandle: edge.targetPort,
    label: edge.sourcePort === 'true' ? 'True' : edge.sourcePort === 'false' ? 'False' : undefined,
    animated: false,
    style: { stroke: '#8b5cf6', strokeWidth: 1.5 },
  }))
}

/** Inverse of toFlowNodes/toFlowEdges: persisted definition from live flow state. */
export function buildFlowDefinition(nodes: FlowNode[], edges: Edge[]): OfficeDefinition {
  return {
    nodes: nodes.map(node => ({
      id: node.id,
      type: node.data.officeType,
      label: node.data.label,
      config: node.data.config,
      position: { x: node.position.x, y: node.position.y },
    })),
    edges: edges.map(edge => ({
      id: edge.id,
      source: edge.source,
      target: edge.target,
      ...(edge.sourceHandle ? { sourcePort: edge.sourceHandle } : {}),
      ...(edge.targetHandle ? { targetPort: edge.targetHandle } : {}),
    })),
  }
}
