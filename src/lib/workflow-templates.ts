/**
 * Workflow Templates Gallery — static template definitions.
 *
 * Differentiator vs n8n / Make / Zapier / Workato / Tray / ActivePieces /
 * Retool: n8n has very limited templates; Zapier hides theirs behind
 * signup; Make has none on the canvas; ActivePieces has a few. None
 * offer a templates gallery directly on the editor. FlowPilot now lets
 * users open a gallery of pre-built workflow templates and insert one
 * in one click — the fastest path from signup to a running workflow.
 *
 * Strictly additive: a new file. No existing code is modified. Each
 * template is a complete WorkflowDefinition (nodes + edges + variables),
 * built from real-world patterns and using only nodes in the existing
 * NODE_CATEGORIES registry. Inserting a template uses the existing
 * applyWorkflowDraft store action — same path the AI Draft button uses.
 *
 * Templates are intentionally conservative: no credentials, no real
 * URLs, no secrets. Each template includes a human-readable name,
 * description, and a "category" tag for grouping. Future commits can
 * swap this static list for an AI-driven template generator; the data
 * shape stays the same.
 */

import type { WorkflowDefinition, WorkflowNode, WorkflowEdge } from '@/lib/types'

export interface WorkflowTemplate {
  /** Stable unique id. */
  id: string
  /** Human-readable name shown in the gallery. */
  name: string
  /** One-line description shown under the name. */
  description: string
  /** Category for grouping (e.g. "Sales", "DevOps", "AI"). */
  category: string
  /** The complete workflow definition inserted on click. */
  definition: WorkflowDefinition
}

/** Helper to build a node with sensible defaults. */
function n(id: string, type: WorkflowNode['type'], x: number, y: number, data: Record<string, unknown> = {}): WorkflowNode {
  return { id, type, position: { x, y }, data: { label: id, ...data } }
}

/** Helper to build an edge. */
function e(id: string, source: string, target: string, sourceHandle?: string): WorkflowEdge {
  return { id, source, target, ...(sourceHandle ? { sourceHandle } : {}) }
}

/**
 * The static template catalog. Each template is a fully-formed
 * WorkflowDefinition using only node types that exist in NODE_CATEGORIES
 * and that the execution engine supports.
 *
 * Templates avoid side-effect nodes (http_request, slack_message,
 * gmail_send, custom_connector) where possible to keep them safe to
 * insert without configuration. When a side-effect node IS used, the
 * existing AI workflow generation rules already require a
 * human_approval node before it; we follow the same convention so the
 * engine accepts the template without modification.
 */
export const WORKFLOW_TEMPLATES: WorkflowTemplate[] = [
  {
    id: 'webhook-to-slack',
    name: 'Webhook → Slack alert',
    description: 'Receive a webhook, format a message, and send it to a Slack channel (with approval).',
    category: 'DevOps',
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Webhook Trigger', method: 'POST', path: 'alert' }),
        n('set-var', 'set_variable', 250, 100, { label: 'Format message', variableName: 'message', value: 'Webhook received' }),
        n('approval', 'human_approval', 500, 100, { label: 'Approve Slack send', message: 'Approve sending this alert to Slack?', expiresInMinutes: 1440 }),
        n('slack', 'slack_message', 750, 100, { label: 'Send Slack Message', channel: '#alerts', text: '', credentialId: '' }),
      ],
      edges: [
        e('e1', 'webhook', 'set-var'),
        e('e2', 'set-var', 'approval'),
        e('e3', 'approval', 'slack'),
      ],
      variables: [],
    },
  },
  {
    id: 'ai-classify-and-route',
    name: 'AI classify → route',
    description: 'Classify incoming text with an AI agent, then route to different branches.',
    category: 'AI',
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Webhook Trigger', method: 'POST', path: 'classify' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Classify text', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'Classify the input into one of: urgent, normal, low. Reply with just the label.', userMessage: '', maxTokens: 100, temperature: 0.1, credentialId: '' }),
        n('router', 'router', 500, 100, { label: 'Route by label', expression: "'normal'", defaultRoute: 'normal', routes: 'urgent,normal,low' }),
        n('urgent', 'set_variable', 750, 0, { label: 'Urgent handling', variableName: 'priority', value: 'urgent' }),
        n('normal', 'set_variable', 750, 100, { label: 'Normal handling', variableName: 'priority', value: 'normal' }),
        n('low', 'set_variable', 750, 200, { label: 'Low handling', variableName: 'priority', value: 'low' }),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'router'),
        e('e3', 'router', 'urgent', 'urgent'),
        e('e4', 'router', 'normal', 'normal'),
        e('e5', 'router', 'low', 'low'),
      ],
      variables: [],
    },
  },
  {
    id: 'github-issue-summarize',
    name: 'GitHub issue → AI summary',
    description: 'Trigger on a webhook (e.g. new GitHub issue), summarize with AI, store the result.',
    category: 'DevOps',
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Issue webhook', method: 'POST', path: 'issue' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Summarize issue', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'Summarize the GitHub issue in 2 sentences.', userMessage: '', maxTokens: 200, temperature: 0.2, credentialId: '' }),
        n('set-var', 'set_variable', 500, 100, { label: 'Store summary', variableName: 'summary', value: '' }),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'set-var'),
      ],
      variables: [],
    },
  },
  {
    id: 'gmail-daily-digest',
    name: 'Gmail digest (manual)',
    description: 'Manually trigger a digest: fetch emails (placeholder), summarize, send to Slack.',
    category: 'Productivity',
    definition: {
      nodes: [
        n('manual', 'manual_trigger', 0, 100, { label: 'Daily digest' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Summarize inbox', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'Summarize today\'s email inbox into a 3-bullet digest.', userMessage: '', maxTokens: 300, temperature: 0.3, credentialId: '' }),
        n('approval', 'human_approval', 500, 100, { label: 'Approve digest', message: 'Approve sending the digest to Slack?', expiresInMinutes: 60 }),
        n('slack', 'slack_message', 750, 100, { label: 'Post digest', channel: '#daily-digest', text: '', credentialId: '' }),
      ],
      edges: [
        e('e1', 'manual', 'ai'),
        e('e2', 'ai', 'approval'),
        e('e3', 'approval', 'slack'),
      ],
      variables: [],
    },
  },
  {
    id: 'rag-knowledge-lookup',
    name: 'Knowledge base lookup',
    description: 'Trigger manually, query the knowledge base, store the answer + sources.',
    category: 'AI',
    definition: {
      nodes: [
        n('manual', 'manual_trigger', 0, 100, { label: 'Manual query' }),
        n('rag', 'rag_query', 250, 100, { label: 'Query knowledge base', query: '', topK: 5, minScore: 0.5, model: 'gpt-4o-mini' }),
        n('set-var', 'set_variable', 500, 100, { label: 'Store answer', variableName: 'answer', value: '' }),
      ],
      edges: [
        e('e1', 'manual', 'rag'),
        e('e2', 'rag', 'set-var'),
      ],
      variables: [],
    },
  },
  {
    id: 'iterator-batch-process',
    name: 'Iterate items → process each',
    description: 'Iterate an array of items and apply a transform to each.',
    category: 'Logic',
    definition: {
      nodes: [
        n('manual', 'manual_trigger', 0, 100, { label: 'Batch start' }),
        n('iterator', 'iterator', 250, 100, { label: 'Iterate items', items: '[]' }),
        n('mapper', 'mapper', 500, 100, { label: 'Map fields', mapping: '{}' }),
        n('aggregator', 'aggregator', 750, 100, { label: 'Aggregate results', source: '', groupBy: '' }),
      ],
      edges: [
        e('e1', 'manual', 'iterator'),
        e('e2', 'iterator', 'mapper'),
        e('e3', 'mapper', 'aggregator'),
      ],
      variables: [],
    },
  },
]

/**
 * Return the unique categories present in the catalog, in first-seen
 * order. Used by the gallery UI to render category tabs.
 */
export function templateCategories(): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const t of WORKFLOW_TEMPLATES) {
    if (!seen.has(t.category)) {
      seen.add(t.category)
      out.push(t.category)
    }
  }
  return out
}

/**
 * Find a template by id. Returns null if not found.
 */
export function findTemplate(id: string): WorkflowTemplate | null {
  return WORKFLOW_TEMPLATES.find(t => t.id === id) ?? null
}
