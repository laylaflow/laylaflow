/**
 * Pure logic for the single "add a step" picker.
 *
 * The picker catalog is derived from active integrations supplied by the
 * server. Category membership is presentation metadata only; runtime
 * availability continues to come from each integration's manifest.
 */
import { NODE_CATEGORIES, getNodeTypeConfig } from '@/lib/node-config'
import { EVENT_TRIGGER_INTEGRATION_OPTIONS } from '@/lib/event-trigger-options'
import type { Integration, NodeTypeConfig } from '@/lib/types'

export type PickerMode = 'trigger' | 'next'
export type PickerGroupId = 'trigger' | 'action' | 'webhook' | 'http' | 'ai' | 'flow' | 'apps'
export type PickerCategoryId =
  | 'social' | 'lead_generation' | 'communication' | 'crm' | 'marketing'
  | 'productivity' | 'data_storage' | 'developer'
export type PickerSectionId = 'starred' | 'all' | 'popular' | PickerCategoryId | 'built_in'

/** The nine browsable categories, in display order. Core Workflow is `built_in`. */
export const PICKER_CATEGORIES: Array<{ id: PickerCategoryId | 'built_in'; label: string; description: string }> = [
  { id: 'social', label: 'Social Media', description: 'Publish and engage on social networks' },
  { id: 'lead_generation', label: 'Lead Generation', description: 'Capture leads from ads and forms' },
  { id: 'communication', label: 'Communication', description: 'Email, chat, SMS and support' },
  { id: 'crm', label: 'CRM', description: 'Contacts, deals and customers' },
  { id: 'marketing', label: 'Marketing', description: 'Campaigns, email lists and online stores' },
  { id: 'productivity', label: 'Productivity', description: 'Tasks, documents, calendars and finance' },
  { id: 'data_storage', label: 'Data and Storage', description: 'Databases, files and analytics' },
  { id: 'developer', label: 'Developer Tools', description: 'APIs, code hosting, AI and utilities' },
  { id: 'built_in', label: 'Core Workflow', description: 'Triggers, logic, data tools and approvals' },
]

const CATEGORY_BY_MANIFEST: Record<string, PickerCategoryId> = {
  social: 'social', lead_generation: 'lead_generation', communication: 'communication', messaging: 'communication',
  crm: 'crm', marketing: 'marketing', ecommerce: 'marketing', productivity: 'productivity', accounting: 'productivity',
  database: 'data_storage', storage: 'data_storage', analytics: 'data_storage',
  developer: 'developer', ai: 'developer', utility: 'developer',
}
// Lead Ads is lead generation even where a catalogue entry says otherwise.
const CATEGORY_OVERRIDES: Record<string, PickerCategoryId> = { facebook_lead_ads: 'lead_generation' }

/** Each app lives in exactly one category. */
export function pickerCategoryOf(key: string, manifestCategory: string | undefined): PickerCategoryId {
  return CATEGORY_OVERRIDES[key] ?? CATEGORY_BY_MANIFEST[manifestCategory ?? ''] ?? 'developer'
}

export interface PickerGroup {
  id: PickerGroupId
  label: string
  description: string
  nodeTypes: string[]
}

const GROUPS: PickerGroup[] = [
  { id: 'trigger', label: 'Triggers', description: 'What starts the workflow', nodeTypes: ['manual_trigger', 'schedule_trigger', 'webhook_trigger', 'event_trigger', 'conversation_trigger', 'jarvis_trigger', 'error_trigger', 'form_trigger', 'email_trigger', 'subworkflow_trigger', 'rss_trigger', 'whatsapp_trigger', 'payment_trigger'] },
  { id: 'apps', label: 'Apps', description: 'Connect an app, then choose a trigger or action', nodeTypes: [] },
  { id: 'webhook', label: 'Webhooks', description: 'Receive or react to web calls', nodeTypes: ['webhook_trigger'] },
  { id: 'http', label: 'HTTP', description: 'Call an external API', nodeTypes: ['http_request'] },
  { id: 'ai', label: 'AI Agent', description: 'Models, agents and knowledge', nodeTypes: ['ai_agent', 'openai_completion', 'rag_query', 'format_social'] },
  { id: 'flow', label: 'Flow & Data', description: 'Branch, loop, approve, wait and reshape data', nodeTypes: ['condition', 'router', 'merge', 'iterator', 'aggregator', 'human_approval', 'respond_to_webhook', 'file', 'convert', 'data_store', 'sub_workflow', 'delay', 'manual_handoff', 'set_variable', 'formula', 'mapper', 'code', 'javascript', 'python'] },
  { id: 'action', label: 'Actions', description: 'Do something in another system', nodeTypes: ['http_request', 'integration_action', 'gmail_send', 'slack_message', 'whatsapp_message', 'spreadsheet', 'github', 'calendar_event', 'zendesk_ticket', 'freshdesk_ticket', 'helpscout_conversation', 'custom_connector', 'mcp_tool'] },
]

/**
 * Ready-made starting points for built-in steps that are really a setting on another step.
 * A public form is the Webhook Trigger with its "Public form" switched on; listing it here makes it
 * a visible, one-click choice instead of a setting nobody finds.
 */
export const BUILT_IN_TRIGGER_CHOICES: PickerChoice[] = [
  {
    type: 'webhook_trigger',
    label: 'Form submission',
    description: 'A public page where visitors fill in a form; each submission starts the workflow',
    dataPatch: {
      label: 'Form submission',
      method: 'POST',
      path: '',
      form: {
        enabled: true,
        title: 'Contact us',
        description: '',
        successMessage: 'Thanks, we got your message.',
        fields: [
          { name: 'name', label: 'Your name', type: 'text', required: true },
          { name: 'email', label: 'Email', type: 'email', required: true },
          { name: 'message', label: 'Message', type: 'textarea', required: false },
        ],
      },
    },
  },
  {
    type: 'webhook_trigger',
    label: 'Chat message',
    description: 'A public chat page; each message a visitor sends starts the workflow and the reply comes from a step you choose',
    dataPatch: {
      label: 'Chat message',
      method: 'POST',
      path: '',
      chat: { enabled: true, title: 'Chat with us', welcome: 'Hi! How can I help?', replyFrom: '' },
    },
  },
]

/** Built-in choices that fit the current position (triggers only appear when choosing what starts the workflow). */
export function builtInChoices(mode: PickerMode, query = ''): PickerChoice[] {
  if (mode !== 'trigger') return []
  const q = query.trim().toLowerCase()
  return BUILT_IN_TRIGGER_CHOICES.filter(choice => !q || `${choice.label} ${choice.description} ${choice.dataPatch?.form ? 'form' : 'chat'}`.toLowerCase().includes(q))
}

/**
 * Ready-made starting points for the Data Store step's row operations.
 * Insert / Update / Lookup / Query / Delete are each one operation on the
 * same step; listing them makes each a one-click choice, like an app's
 * operations, instead of a setting nobody finds.
 */
export const DATA_STORE_OPERATION_CHOICES: PickerChoice[] = [
  { type: 'data_store', label: 'Insert Row', description: 'Add a new row to a persistent data store; the row gets a fresh key', dataPatch: { label: 'Insert Row', operation: 'add', storeName: '', value: '' } },
  { type: 'data_store', label: 'Update Row', description: 'Merge new column values into an existing row by its key', dataPatch: { label: 'Update Row', operation: 'update', storeName: '', key: '', value: '' } },
  { type: 'data_store', label: 'Lookup Row', description: 'Find rows where one column equals a value', dataPatch: { label: 'Lookup Row', operation: 'find', storeName: '', column: '', equals: '' } },
  { type: 'data_store', label: 'Query Rows', description: 'Find rows matching several conditions, for example Status equals Approved and scheduled_at lte now()', dataPatch: { label: 'Query Rows', operation: 'query', storeName: '', conditions: [] } },
  { type: 'data_store', label: 'Delete Row', description: 'Remove a row from a data store by its key', dataPatch: { label: 'Delete Row', operation: 'delete', storeName: '', key: '' } },
]

/** Built-in step choices for the current position (row operations never appear in trigger mode). */
export function builtInStepChoices(mode: PickerMode, query = ''): PickerChoice[] {
  if (mode === 'trigger') return []
  const q = query.trim().toLowerCase()
  return DATA_STORE_OPERATION_CHOICES.filter(choice => !q || `${choice.label} ${choice.description}`.toLowerCase().includes(q))
}

const POPULAR_APP_KEYS = new Set([
  'slack', 'gmail', 'google_sheets', 'notion', 'hubspot', 'salesforce',
  'facebook_pages', 'facebook_messenger', 'facebook_lead_ads', 'instagram', 'linkedin', 'whatsapp', 'shopify',
])

export function pickerGroups(mode: PickerMode): PickerGroup[] {
  const order: PickerGroupId[] = mode === 'trigger'
    ? ['trigger', 'apps', 'webhook', 'http', 'ai']
    : ['action', 'apps', 'ai', 'http', 'flow']
  return order.map(id => GROUPS.find(group => group.id === id)!).filter(Boolean)
}

export function groupNodes(group: PickerGroup, mode: PickerMode): NodeTypeConfig[] {
  const configs = group.nodeTypes
    .map(type => getNodeTypeConfig(type))
    .filter((config): config is NodeTypeConfig => !!config && !config.hidden)
  return mode === 'next' ? configs.filter(config => config.editor !== 'trigger') : configs
}

export interface PickerApp {
  key: string
  name: string
  logoUrl: string
  triggerCount: number
  actionCount: number
  category: PickerCategoryId
}

export function appTriggerOptions(appKey: string) {
  return EVENT_TRIGGER_INTEGRATION_OPTIONS.filter(option => option.id === appKey)
}

export function pickerApps(integrations: Integration[], mode: PickerMode): PickerApp[] {
  const apps: PickerApp[] = []
  for (const integration of integrations) {
    if (integration.isActive === false) continue
    const actionCount = (integration.operations ?? []).filter(operation => operation.runtimeAvailable !== false).length
    const triggerCount = appTriggerOptions(integration.key).length
    if (mode === 'trigger' ? triggerCount === 0 : actionCount === 0) continue
    apps.push({ key: integration.key, name: integration.name, logoUrl: integration.logoUrl, triggerCount, actionCount, category: pickerCategoryOf(integration.key, integration.category) })
  }
  return apps.sort((a, b) => a.name.localeCompare(b.name))
}

export function pickerAppsForSection(apps: PickerApp[], section: PickerSectionId, starredKeys: ReadonlySet<string>): PickerApp[] {
  switch (section) {
    case 'starred':
      return apps.filter(app => starredKeys.has(app.key))
    case 'popular':
      return apps.filter(app => POPULAR_APP_KEYS.has(app.key))
    case 'all':
      return apps
    case 'built_in':
      return []
    default:
      return apps.filter(app => app.category === section)
  }
}

export interface PickerChoice {
  /** Heading to list the choice under inside an app ("Posts", "Comments"); only apps with many operations set it. */
  group?: string
  type: string
  label: string
  description: string
  dataPatch: Record<string, unknown>
}

export function appChoices(integration: Integration, mode: PickerMode): PickerChoice[] {
  if (mode === 'trigger') {
    return appTriggerOptions(integration.key).map(option => ({
      type: 'event_trigger',
      label: option.label.includes('—') ? option.label.split('—')[1].trim() : option.label,
      description: option.label,
      dataPatch: { label: option.label, integration: option.id, event: option.event, credentialId: '', config: structuredClone(option.defaultConfig) },
    }))
  }
  return (integration.operations ?? [])
    .filter(operation => operation.runtimeAvailable !== false)
    .map(operation => ({
      group: operation.group,
      type: 'integration_action',
      label: operation.name,
      description: operation.description || `${integration.name} action`,
      dataPatch: { label: `${integration.name}: ${operation.name}`, integration: integration.key, operation: operation.key, credentialId: '', input: {} },
    }))
}

export interface SearchResults {
  nodes: NodeTypeConfig[]
  apps: PickerApp[]
  choices: Array<{ appKey: string; appName: string; choice: PickerChoice }>
  /** Ready-made built-in choices such as "Form submission". */
  builtIn: PickerChoice[]
}

/** Search core nodes, apps and provider-specific modules. */
export function searchPicker(query: string, integrations: Integration[], mode: PickerMode): SearchResults {
  const q = query.trim().toLowerCase()
  if (!q) return { nodes: [], apps: [], choices: [], builtIn: [] }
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
  const available = new Set(pickerApps(integrations, mode).map(app => app.key))
  const apps = integrations
    .filter(integration => available.has(integration.key) && `${integration.name} ${integration.key}`.toLowerCase().includes(q))
    .map(integration => ({
      key: integration.key,
      name: integration.name,
      logoUrl: integration.logoUrl,
      triggerCount: appTriggerOptions(integration.key).length,
      actionCount: (integration.operations ?? []).filter(operation => operation.runtimeAvailable !== false).length,
      category: pickerCategoryOf(integration.key, integration.category),
    }))
    .sort((a, b) => a.name.localeCompare(b.name))
  const choices = integrations
    .filter(integration => available.has(integration.key))
    .flatMap(integration => appChoices(integration, mode)
      .filter(choice => `${choice.label} ${choice.description} ${String(choice.dataPatch.operation ?? choice.dataPatch.event ?? '')}`.toLowerCase().includes(q))
      .map(choice => ({
        appKey: integration.key,
        appName: integration.name,
        choice: { ...choice, description: `${integration.name} · ${choice.description}` },
      })))
  return { nodes, apps, choices, builtIn: [...builtInChoices(mode, q), ...builtInStepChoices(mode, q)] }
}

/** Apps the person added most recently, newest first, no repeats, at most `limit`. */
export function pushRecentApp(current: string[], key: string, limit = 6): string[] {
  if (!key || key.length > 100) return current.slice(0, limit)
  return [key, ...current.filter(item => item !== key)].slice(0, limit)
}
