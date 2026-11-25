/**
 * Pure logic for the single "add a step" picker.
 *
 * One picker replaces the side palette. The first screen shows a handful of
 * groups; choosing "Apps" (or searching an app name) shows that app's triggers
 * and actions. Everything here is data in, data out, so it can be tested
 * without rendering.
 */
import { NODE_CATEGORIES, getNodeTypeConfig } from '@/lib/node-config'
import { EVENT_TRIGGER_INTEGRATION_OPTIONS } from '@/lib/event-trigger-options'
import type { Integration, NodeTypeConfig } from '@/lib/types'

export type PickerMode = 'trigger' | 'next'

export type PickerGroupId = 'trigger' | 'action' | 'webhook' | 'http' | 'ai' | 'logic' | 'transform' | 'apps'

export interface PickerGroup {
  id: PickerGroupId
  label: string
  description: string
  /** Core node types shown inside the group. Apps are resolved separately. */
  nodeTypes: string[]
}

const GROUPS: PickerGroup[] = [
  { id: 'trigger', label: 'Trigger', description: 'What starts the workflow', nodeTypes: ['manual_trigger', 'schedule_trigger', 'webhook_trigger', 'event_trigger'] },
  { id: 'apps', label: 'Apps', description: 'Pick an app, then a trigger or action', nodeTypes: [] },
  { id: 'webhook', label: 'Webhook', description: 'Receive or react to web calls', nodeTypes: ['webhook_trigger'] },
  { id: 'http', label: 'HTTP', description: 'Call any public API', nodeTypes: ['http_request'] },
  { id: 'ai', label: 'AI', description: 'Models, agents and knowledge', nodeTypes: ['ai_agent', 'openai_completion', 'rag_query'] },
  { id: 'logic', label: 'Logic and flow', description: 'Branch, loop, approve, wait', nodeTypes: ['condition', 'router', 'iterator', 'aggregator', 'human_approval', 'data_store', 'sub_workflow', 'delay'] },
  { id: 'transform', label: 'Transform', description: 'Reshape and compute data', nodeTypes: ['set_variable', 'formula', 'mapper', 'code', 'javascript'] },
  { id: 'action', label: 'Action', description: 'Do something in another system', nodeTypes: ['http_request', 'integration_action', 'gmail_send', 'slack_message', 'whatsapp_message', 'spreadsheet', 'github', 'calendar_event', 'zendesk_ticket', 'freshdesk_ticket', 'helpscout_conversation', 'custom_connector', 'mcp_tool'] },
]

/** Groups shown on the first screen for the given mode. */
export function pickerGroups(mode: PickerMode): PickerGroup[] {
  const order: PickerGroupId[] = mode === 'trigger'
    ? ['trigger', 'apps', 'webhook', 'http', 'ai']
    : ['action', 'apps', 'ai', 'http', 'logic', 'transform']
  return order.map(id => GROUPS.find(g => g.id === id)!).filter(Boolean)
}

/** Resolve a group's core node configs, dropping hidden and unknown types. */
export function groupNodes(group: PickerGroup, mode: PickerMode): NodeTypeConfig[] {
  const configs = group.nodeTypes
    .map(type => getNodeTypeConfig(type))
    .filter((c): c is NodeTypeConfig => !!c && !c.hidden)
  // A trigger can only start a workflow; after the first step it is never offered.
  return mode === 'next' ? configs.filter(c => c.editor !== 'trigger') : configs
}

export interface PickerApp {
  key: string
  name: string
  logoUrl: string
  triggerCount: number
  actionCount: number
}

/** The event triggers a given app supports today (the same list the property panel uses). */
export function appTriggerOptions(appKey: string) {
  return EVENT_TRIGGER_INTEGRATION_OPTIONS.filter(option => option.id === appKey)
}

/** Apps that can be offered in this mode, with at least one usable entry. */
export function pickerApps(integrations: Integration[], mode: PickerMode): PickerApp[] {
  const apps: PickerApp[] = []
  for (const integration of integrations) {
    if (integration.isActive === false) continue
    const actionCount = (integration.operations ?? []).filter(op => op.runtimeAvailable !== false).length
    const triggerCount = appTriggerOptions(integration.key).length
    if (mode === 'trigger' ? triggerCount === 0 : actionCount === 0) continue
    apps.push({ key: integration.key, name: integration.name, logoUrl: integration.logoUrl, triggerCount, actionCount })
  }
  return apps.sort((a, b) => a.name.localeCompare(b.name))
}

export interface PickerChoice {
  /** Node type to add. */
  type: string
  label: string
  description: string
  /** Data merged over the node's default data. */
  dataPatch: Record<string, unknown>
}

/** Triggers and actions for one app, as ready-to-add choices. */
export function appChoices(integration: Integration, mode: PickerMode): PickerChoice[] {
  if (mode === 'trigger') {
    return appTriggerOptions(integration.key).map(option => ({
      type: 'event_trigger',
      label: option.label.includes('—') ? option.label.split('—')[1].trim() : option.label,
      description: `${integration.name} trigger`,
      dataPatch: { label: option.label, integration: option.id, event: option.event, credentialId: '', config: structuredClone(option.defaultConfig) },
    }))
  }
  return (integration.operations ?? [])
    .filter(op => op.runtimeAvailable !== false)
    .map(op => ({
      type: 'integration_action',
      label: op.name,
      description: op.description || `${integration.name} action`,
      dataPatch: { label: `${integration.name}: ${op.name}`, integration: integration.key, operation: op.key, credentialId: '', input: {} },
    }))
}

export interface SearchResults {
  nodes: NodeTypeConfig[]
  apps: PickerApp[]
}

/** Search across core nodes and apps. An empty query returns nothing, the groups are the default view. */
export function searchPicker(query: string, integrations: Integration[], mode: PickerMode): SearchResults {
  const q = query.trim().toLowerCase()
  if (!q) return { nodes: [], apps: [] }
  const seen = new Set<string>()
  const nodes: NodeTypeConfig[] = []
  for (const category of NODE_CATEGORIES) {
    for (const node of category.nodeTypes) {
      if (node.hidden || seen.has(node.type)) continue
      if (mode === 'next' && node.editor === 'trigger') continue
      if (mode === 'trigger' && node.editor !== 'trigger') continue
      if (`${node.label} ${node.description} ${node.type}`.toLowerCase().includes(q)) {
        seen.add(node.type)
        nodes.push(node)
      }
    }
  }
  const apps = pickerApps(integrations, mode).filter(app => `${app.name} ${app.key}`.toLowerCase().includes(q))
  return { nodes, apps }
}
