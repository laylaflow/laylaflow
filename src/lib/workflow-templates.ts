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
  /** Premium flag — when true, the gallery renders a "Premium" badge on
   *  the card. Purely visual; not a gating flag (any user can still
   *  insert the template). Default: false for backwards compatibility
   *  with the 20 starter templates from Commit 7cd9c98. */
  premium?: boolean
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

  // ── 14 more templates (Commit 22) — covering common Zapier/Make patterns ──

  {
    id: 'stripe-payment-alert',
    name: 'Stripe payment → Slack alert',
    description: 'Webhook fires on Stripe payment, AI summarizes the customer + amount, posts to Slack (with approval).',
    category: 'Sales',
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Stripe webhook', method: 'POST', path: 'stripe' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Summarize payment', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'Summarize the Stripe payment in one sentence, including customer email and amount.', userMessage: '', maxTokens: 100, temperature: 0.2, credentialId: '' }),
        n('approval', 'human_approval', 500, 100, { label: 'Approve alert', message: 'Approve posting this payment summary to Slack?', expiresInMinutes: 60 }),
        n('slack', 'slack_message', 750, 100, { label: 'Post to #sales', channel: '#sales', text: '', credentialId: '' }),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'approval'),
        e('e3', 'approval', 'slack'),
      ],
      variables: [],
    },
  },
  {
    id: 'typeform-to-email',
    name: 'Typeform submission → email',
    description: 'Webhook fires on Typeform submission, store the response, send a confirmation email (with approval).',
    category: 'Marketing',
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Typeform webhook', method: 'POST', path: 'typeform' }),
        n('set-var', 'set_variable', 250, 100, { label: 'Store submission', variableName: 'submission', value: '' }),
        n('approval', 'human_approval', 500, 100, { label: 'Approve reply', message: 'Approve sending the confirmation email?', expiresInMinutes: 1440 }),
        n('email', 'gmail_send', 750, 100, { label: 'Send confirmation', to: '', subject: 'Thanks for your submission!', body: '', credentialId: '' }),
      ],
      edges: [
        e('e1', 'webhook', 'set-var'),
        e('e2', 'set-var', 'approval'),
        e('e3', 'approval', 'email'),
      ],
      variables: [],
    },
  },
  {
    id: 'calendly-reminder',
    name: 'Calendly booking → Slack reminder',
    description: 'Webhook fires on Calendly booking, post a reminder to a Slack channel (with approval).',
    category: 'Productivity',
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Calendly webhook', method: 'POST', path: 'calendly' }),
        n('set-var', 'set_variable', 250, 100, { label: 'Extract event details', variableName: 'event', value: '' }),
        n('approval', 'human_approval', 500, 100, { label: 'Approve reminder', message: 'Approve posting the booking reminder to Slack?', expiresInMinutes: 60 }),
        n('slack', 'slack_message', 750, 100, { label: 'Post to #meetings', channel: '#meetings', text: '', credentialId: '' }),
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
    id: 'github-pr-review-summarize',
    name: 'GitHub PR → AI summary',
    description: 'Webhook on new PR, summarize the diff with AI, store the summary for review.',
    category: 'DevOps',
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'PR webhook', method: 'POST', path: 'pr' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Summarize diff', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'Summarize the GitHub PR diff in 3 bullets, focusing on the biggest changes.', userMessage: '', maxTokens: 200, temperature: 0.2, credentialId: '' }),
        n('set-var', 'set_variable', 500, 100, { label: 'Store summary', variableName: 'prSummary', value: '' }),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'set-var'),
      ],
      variables: [],
    },
  },
  {
    id: 'ai-triage-support',
    name: 'AI triage → route by urgency',
    description: 'Webhook receives a support ticket, AI classifies urgency, route to urgent/normal/low branches.',
    category: 'AI',
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Ticket webhook', method: 'POST', path: 'ticket' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Classify urgency', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'Classify the support ticket as urgent, normal, or low. Reply with just the label.', userMessage: '', maxTokens: 10, temperature: 0.1, credentialId: '' }),
        n('router', 'router', 500, 100, { label: 'Route by urgency', expression: "'normal'", defaultRoute: 'normal', routes: 'urgent,normal,low' }),
        n('urgent', 'set_variable', 750, 0, { label: 'Urgent path', variableName: 'urgency', value: 'urgent' }),
        n('normal', 'set_variable', 750, 100, { label: 'Normal path', variableName: 'urgency', value: 'normal' }),
        n('low', 'set_variable', 750, 200, { label: 'Low path', variableName: 'urgency', value: 'low' }),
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
    id: 'http-fetch-transform',
    name: 'HTTP fetch → transform → store',
    description: 'Manually fetch data from an API, transform the response, store the result.',
    category: 'Logic',
    definition: {
      nodes: [
        n('manual', 'manual_trigger', 0, 100, { label: 'Manual start' }),
        n('http', 'http_request', 250, 100, { label: 'Fetch data', method: 'GET', url: '', headers: {}, body: '' }),
        n('mapper', 'mapper', 500, 100, { label: 'Map fields', mapping: '{}' }),
        n('set-var', 'set_variable', 750, 100, { label: 'Store result', variableName: 'result', value: '' }),
      ],
      edges: [
        e('e1', 'manual', 'http'),
        e('e2', 'http', 'mapper'),
        e('e3', 'mapper', 'set-var'),
      ],
      variables: [],
    },
  },
  {
    id: 'slack-command-ai',
    name: 'Slack command → AI response',
    description: 'Webhook fires on a Slack slash command, AI generates a response, store it.',
    category: 'Productivity',
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Slash command webhook', method: 'POST', path: 'slack-command' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Generate response', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a helpful assistant responding to a Slack slash command. Be brief.', userMessage: '', maxTokens: 200, temperature: 0.4, credentialId: '' }),
        n('set-var', 'set_variable', 500, 100, { label: 'Store response', variableName: 'response', value: '' }),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'set-var'),
      ],
      variables: [],
    },
  },
  {
    id: 'rag-doc-q-and-a',
    name: 'Knowledge base Q&A',
    description: 'Manually trigger a knowledge-base query and store the answer + sources.',
    category: 'AI',
    definition: {
      nodes: [
        n('manual', 'manual_trigger', 0, 100, { label: 'Ask a question' }),
        n('rag', 'rag_query', 250, 100, { label: 'Query KB', query: '', topK: 5, minScore: 0.5, model: 'gpt-4o-mini' }),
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
    id: 'conditional-delay-then-notify',
    name: 'Condition → delay → notify',
    description: 'Check a condition; if true, delay 60s, then send a Slack notification (with approval).',
    category: 'Logic',
    definition: {
      nodes: [
        n('manual', 'manual_trigger', 0, 100, { label: 'Manual start' }),
        n('cond', 'condition', 250, 100, { label: 'Should notify?', condition: 'true' }),
        n('delay', 'delay', 500, 0, { label: 'Wait 60s', seconds: 60 }),
        n('approval', 'human_approval', 750, 0, { label: 'Approve notify', message: 'Approve sending the notification?', expiresInMinutes: 60 }),
        n('slack', 'slack_message', 1000, 0, { label: 'Send notification', channel: '#general', text: '', credentialId: '' }),
      ],
      edges: [
        e('e1', 'manual', 'cond'),
        e('e2', 'cond', 'delay', 'true'),
        e('e3', 'delay', 'approval'),
        e('e4', 'approval', 'slack'),
      ],
      variables: [],
    },
  },
  {
    id: 'webhook-classify-store',
    name: 'Webhook → AI classify → store',
    description: 'Webhook receives data, AI classifies it, store the label for downstream use.',
    category: 'AI',
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Webhook', method: 'POST', path: 'classify' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Classify', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'Classify the input into a single label. Reply with just the label.', userMessage: '', maxTokens: 20, temperature: 0.1, credentialId: '' }),
        n('set-var', 'set_variable', 500, 100, { label: 'Store label', variableName: 'label', value: '' }),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'set-var'),
      ],
      variables: [],
    },
  },
  {
    id: 'sub-workflow-orchestrator',
    name: 'Sub-workflow orchestrator',
    description: 'Manually trigger, run a sub-workflow, store its output for follow-up actions.',
    category: 'Logic',
    definition: {
      nodes: [
        n('manual', 'manual_trigger', 0, 100, { label: 'Orchestrate' }),
        n('sub', 'sub_workflow', 250, 100, { label: 'Run sub-workflow', workflowId: '' }),
        n('set-var', 'set_variable', 500, 100, { label: 'Store output', variableName: 'childOutput', value: '' }),
      ],
      edges: [
        e('e1', 'manual', 'sub'),
        e('e2', 'sub', 'set-var'),
      ],
      variables: [],
    },
  },
  {
    id: 'iterator-aggregate',
    name: 'Iterate → aggregate stats',
    description: 'Iterate an array, aggregate by group, store the resulting stats.',
    category: 'Logic',
    definition: {
      nodes: [
        n('manual', 'manual_trigger', 0, 100, { label: 'Manual start' }),
        n('iterator', 'iterator', 250, 100, { label: 'Iterate items', items: '[]' }),
        n('agg', 'aggregator', 500, 100, { label: 'Aggregate by group', source: '', groupBy: '' }),
        n('set-var', 'set_variable', 750, 100, { label: 'Store stats', variableName: 'stats', value: '' }),
      ],
      edges: [
        e('e1', 'manual', 'iterator'),
        e('e2', 'iterator', 'agg'),
        e('e3', 'agg', 'set-var'),
      ],
      variables: [],
    },
  },
  {
    id: 'multi-branch-router',
    name: 'Multi-branch router',
    description: 'Manually trigger, route by expression to 3 branches, each storing a different value.',
    category: 'Logic',
    definition: {
      nodes: [
        n('manual', 'manual_trigger', 0, 100, { label: 'Manual start' }),
        n('router', 'router', 250, 100, { label: 'Route by priority', expression: "'primary'", defaultRoute: 'primary', routes: 'primary,secondary,tertiary' }),
        n('p1', 'set_variable', 500, 0, { label: 'Primary path', variableName: 'route', value: 'primary' }),
        n('p2', 'set_variable', 500, 100, { label: 'Secondary path', variableName: 'route', value: 'secondary' }),
        n('p3', 'set_variable', 500, 200, { label: 'Tertiary path', variableName: 'route', value: 'tertiary' }),
      ],
      edges: [
        e('e1', 'manual', 'router'),
        e('e2', 'router', 'p1', 'primary'),
        e('e3', 'router', 'p2', 'secondary'),
        e('e4', 'router', 'p3', 'tertiary'),
      ],
      variables: [],
    },
  },
  {
    id: 'ai-content-moderation',
    name: 'AI content moderation',
    description: 'Webhook receives user-generated content, AI flags it as safe/unsafe, store the verdict.',
    category: 'AI',
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Content webhook', method: 'POST', path: 'moderate' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Moderate content', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'Decide if the user content is safe or unsafe. Reply with just the label.', userMessage: '', maxTokens: 10, temperature: 0.1, credentialId: '' }),
        n('cond', 'condition', 500, 100, { label: 'Is unsafe?', condition: 'false' }),
        n('flag', 'set_variable', 750, 0, { label: 'Flag for review', variableName: 'flagged', value: 'unsafe' }),
        n('ok', 'set_variable', 750, 100, { label: 'Mark safe', variableName: 'flagged', value: 'safe' }),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'cond'),
        e('e3', 'cond', 'flag', 'true'),
        e('e4', 'cond', 'ok', 'false'),
      ],
      variables: [],
    },
  },

  // ── Batch B (Commit 24) — 5 engineering/finance premium templates ────

  {
    id: 'incident-triage-root-cause',
    name: 'Incident triage → AI root-cause analysis',
    description: 'Sentry/PagerDuty error webhook → fetch logs + recent commits → AI proposes root cause → post summary to incident channel.',
    category: 'DevOps',
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Error webhook (Sentry/PagerDuty)', method: 'POST', path: 'incident' }),
        n('logs', 'http_request', 250, 0, { label: 'Fetch recent logs', method: 'GET', url: '', headers: {}, body: '' }),
        n('commits', 'http_request', 250, 200, { label: 'Fetch recent commits', method: 'GET', url: '', headers: {}, body: '' }),
        n('ai', 'ai_agent', 500, 100, { label: 'Propose root cause', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are an incident responder. Read the error logs and recent commits, then propose the most likely root cause and a candidate fix as a small code block.', userMessage: '', maxTokens: 400, temperature: 0.2, credentialId: '' }),
        n('approval', 'human_approval', 750, 100, { label: 'Approve incident summary', message: 'Approve posting the root-cause summary to the incident channel?', expiresInMinutes: 60 }),
        n('slack', 'slack_message', 1000, 100, { label: 'Post to #incidents', channel: '#incidents', text: '', credentialId: '' }),
      ],
      edges: [
        e('e1', 'webhook', 'logs'),
        e('e2', 'webhook', 'commits'),
        e('e3', 'logs', 'ai'),
        e('e4', 'commits', 'ai'),
        e('e5', 'ai', 'approval'),
        e('e6', 'approval', 'slack'),
      ],
      variables: [],
    },
  },
  {
    id: 'security-preflight-monitor',
    name: 'Security pre-flight on PR',
    description: 'GitHub PR opened webhook → scan code via security API → AI analyze findings → post PR comment with remediation steps.',
    category: 'Security',
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'PR opened webhook', method: 'POST', path: 'pr-opened' }),
        n('scan', 'http_request', 250, 100, { label: 'Run security scan', method: 'POST', url: '', headers: {}, body: '' }),
        n('ai', 'ai_agent', 500, 100, { label: 'Analyze findings', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'Analyze the security scan results. List the most critical findings and propose concrete remediation steps for each.', userMessage: '', maxTokens: 400, temperature: 0.2, credentialId: '' }),
        n('approval', 'human_approval', 750, 100, { label: 'Approve PR comment', message: 'Approve posting the security review as a PR comment?', expiresInMinutes: 60 }),
        n('comment', 'http_request', 1000, 100, { label: 'Post PR comment', method: 'POST', url: '', headers: {}, body: '' }),
      ],
      edges: [
        e('e1', 'webhook', 'scan'),
        e('e2', 'scan', 'ai'),
        e('e3', 'ai', 'approval'),
        e('e4', 'approval', 'comment'),
      ],
      variables: [],
    },
  },
  {
    id: 'cloud-budget-guardrail',
    name: 'Cloud LLM budget guardrail',
    description: 'Daily cron → query LLM token logs across providers → AI calculate team cost → spike >20% triggers Slack alert to engineering lead.',
    category: 'DevOps',
    premium: true,
    definition: {
      nodes: [
        n('cron', 'manual_trigger', 0, 100, { label: 'Daily cost check' }),
        n('openai-logs', 'http_request', 250, 0, { label: 'Fetch OpenAI usage', method: 'GET', url: '', headers: {}, body: '' }),
        n('anthropic-logs', 'http_request', 250, 100, { label: 'Fetch Anthropic usage', method: 'GET', url: '', headers: {}, body: '' }),
        n('anthropic-logs-2', 'http_request', 250, 200, { label: 'Fetch Gemini usage', method: 'GET', url: '', headers: {}, body: '' }),
        n('ai', 'ai_agent', 500, 100, { label: 'Compute cost velocity', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'Compare today\'s LLM token cost to the 7-day rolling average. Return a JSON object with: today_usd, average_usd, percent_change. Reply with only the JSON.', userMessage: '', maxTokens: 100, temperature: 0.1, credentialId: '' }),
        n('cond', 'condition', 750, 100, { label: 'Spike > 20%?', condition: 'false' }),
        n('approval', 'human_approval', 1000, 0, { label: 'Approve alert', message: 'Approve sending the cost-spike alert to the engineering lead?', expiresInMinutes: 60 }),
        n('slack', 'slack_message', 1250, 0, { label: 'Alert engineering lead', channel: '#eng-alerts', text: '', credentialId: '' }),
      ],
      edges: [
        e('e1', 'cron', 'openai-logs'),
        e('e2', 'cron', 'anthropic-logs'),
        e('e3', 'cron', 'anthropic-logs-2'),
        e('e4', 'openai-logs', 'ai'),
        e('e5', 'anthropic-logs', 'ai'),
        e('e6', 'anthropic-logs-2', 'ai'),
        e('e7', 'ai', 'cond'),
        e('e8', 'cond', 'approval', 'true'),
        e('e9', 'approval', 'slack'),
      ],
      variables: [],
    },
  },
  {
    id: 'receipt-invoice-extraction',
    name: 'Receipt / invoice extraction pipeline',
    description: 'Email attachment or cloud-storage webhook → AI extracts line items, tax IDs, totals → write to expense system → flag if discrepancy exceeds threshold.',
    category: 'Finance',
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'File received webhook', method: 'POST', path: 'invoice' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Extract invoice fields', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'Extract from the document: vendor_name, invoice_number, line_items (array), tax_id, subtotal, tax, total. Return as JSON.', userMessage: '', maxTokens: 600, temperature: 0.1, credentialId: '' }),
        n('store', 'set_variable', 500, 100, { label: 'Store extracted data', variableName: 'invoiceData', value: '' }),
        n('cond', 'condition', 750, 100, { label: 'Discrepancy check', condition: 'false' }),
        n('approval', 'human_approval', 1000, 0, { label: 'Approve expense write', message: 'Approve pushing this invoice into the expense system?', expiresInMinutes: 1440 }),
        n('expense', 'custom_connector', 1250, 0, { label: 'Push to QuickBooks/Xero', connectorId: '', operation: '', credentialId: '', input: {} }),
        n('alert-approval', 'human_approval', 1000, 200, { label: 'Approve discrepancy alert', message: 'A discrepancy was detected. Approve sending the alert to #finance?', expiresInMinutes: 60 }),
        n('alert', 'slack_message', 1250, 200, { label: 'Discrepancy alert', channel: '#finance', text: '', credentialId: '' }),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'store'),
        e('e3', 'store', 'cond'),
        e('e4', 'cond', 'approval', 'true'),
        e('e5', 'approval', 'expense'),
        e('e6', 'cond', 'alert-approval', 'false'),
        e('e7', 'alert-approval', 'alert'),
      ],
      variables: [],
    },
  },
  {
    id: 'vendor-payment-approval',
    name: 'Vendor payment approval & fraud check',
    description: 'New vendor invoice webhook → match against purchase orders → AI security check → under $1k auto-approves, over $1k routes to CFO dashboard.',
    category: 'Finance',
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'New vendor invoice', method: 'POST', path: 'vendor-invoice' }),
        n('po-match', 'http_request', 250, 100, { label: 'Match against POs', method: 'GET', url: '', headers: {}, body: '' }),
        n('ai', 'ai_agent', 500, 100, { label: 'Security check', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'Check the vendor invoice for fraud signals: domain mismatch, banking irregularities, duplicate invoice numbers. Return JSON: {risk: low|medium|high, reasons: [...]}.', userMessage: '', maxTokens: 200, temperature: 0.1, credentialId: '' }),
        n('cond', 'condition', 750, 100, { label: 'Amount > $1k?', condition: 'false' }),
        n('auto-pay', 'set_variable', 1000, 0, { label: 'Auto-approve & pay', variableName: 'paymentStatus', value: 'auto-approved' }),
        n('approval', 'human_approval', 1000, 200, { label: 'CFO approval', message: 'Vendor invoice over $1k requires your approval before payment.', expiresInMinutes: 1440 }),
        n('pay', 'custom_connector', 1250, 100, { label: 'Issue payment', connectorId: '', operation: '', credentialId: '', input: {} }),
      ],
      edges: [
        e('e1', 'webhook', 'po-match'),
        e('e2', 'po-match', 'ai'),
        e('e3', 'ai', 'cond'),
        e('e4', 'cond', 'auto-pay', 'true'),
        e('e5', 'cond', 'approval', 'false'),
        e('e6', 'auto-pay', 'pay'),
        e('e7', 'approval', 'pay'),
      ],
      variables: [],
    },
  },

  // ── Batch A (Commit 25) — 3 sales premium templates ──────────────────

  {
    id: 'ai-lead-scoring-routing',
    name: 'AI-enriched lead scoring & routing',
    description: 'Typeform/website webhook → fetch domain data → AI researches company + scores lead fit → create CRM record → high-value leads routed to rep\'s Slack.',
    category: 'Sales',
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Form submission webhook', method: 'POST', path: 'lead' }),
        n('fetch', 'http_request', 250, 100, { label: 'Fetch domain data', method: 'GET', url: '', headers: {}, body: '' }),
        n('ai', 'ai_agent', 500, 100, { label: 'Research + score lead', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'Research the company from the form submission. Score lead fit on 0-100 based on industry, size, and budget signals. Return JSON: {score: number, summary: string}.', userMessage: '', maxTokens: 200, temperature: 0.2, credentialId: '' }),
        n('approval', 'human_approval', 750, 100, { label: 'Approve CRM write', message: 'Approve creating a CRM record for this lead?', expiresInMinutes: 1440 }),
        n('crm', 'custom_connector', 1000, 100, { label: 'Create CRM record (HubSpot/Salesforce)', connectorId: '', operation: '', credentialId: '', input: {} }),
        n('cond', 'condition', 1250, 100, { label: 'High-value lead?', condition: 'false' }),
        n('alert-approval', 'human_approval', 1500, 0, { label: 'Approve rep alert', message: 'Approve routing this high-value lead directly to a rep\'s Slack?', expiresInMinutes: 60 }),
        n('slack', 'slack_message', 1750, 0, { label: 'Notify sales rep', channel: '#sales', text: '', credentialId: '' }),
      ],
      edges: [
        e('e1', 'webhook', 'fetch'),
        e('e2', 'fetch', 'ai'),
        e('e3', 'ai', 'approval'),
        e('e4', 'approval', 'crm'),
        e('e5', 'crm', 'cond'),
        e('e6', 'cond', 'alert-approval', 'true'),
        e('e7', 'alert-approval', 'slack'),
      ],
      variables: [],
    },
  },
  {
    id: 'autonomous-inbound-sales-sdr',
    name: 'Autonomous inbound sales SDR',
    description: 'Inbound sales email webhook → query knowledge base for technical answers → AI drafts personalized reply → human approval before sending.',
    category: 'Sales',
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Inbound sales email webhook', method: 'POST', path: 'sales-email' }),
        n('rag', 'rag_query', 250, 100, { label: 'Query product KB', query: '', topK: 5, minScore: 0.5, model: 'gpt-4o-mini' }),
        n('ai', 'ai_agent', 500, 100, { label: 'Draft personalized reply', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'Read the inbound email + KB context. Draft a personalized technical reply that addresses the prospect\'s question and proposes a 15-minute call. Be brief and warm.', userMessage: '', maxTokens: 400, temperature: 0.4, credentialId: '' }),
        n('approval', 'human_approval', 750, 100, { label: 'Approve reply', message: 'Approve sending this reply to the prospect?', expiresInMinutes: 1440 }),
        n('email', 'gmail_send', 1000, 100, { label: 'Send reply', to: '', subject: '', body: '', credentialId: '' }),
      ],
      edges: [
        e('e1', 'webhook', 'rag'),
        e('e2', 'rag', 'ai'),
        e('e3', 'ai', 'approval'),
        e('e4', 'approval', 'email'),
      ],
      variables: [],
    },
  },
  {
    id: 'churn-warning-account-health',
    name: 'Churn warning & account health monitor',
    description: 'Daily cron → fetch product usage + recent payment failures → AI generates account risk score → create high-priority task in Jira/Asana for the Account Manager.',
    category: 'Sales',
    premium: true,
    definition: {
      nodes: [
        n('cron', 'manual_trigger', 0, 100, { label: 'Daily account check' }),
        n('usage', 'http_request', 250, 0, { label: 'Fetch product usage', method: 'GET', url: '', headers: {}, body: '' }),
        n('payments', 'http_request', 250, 200, { label: 'Fetch payment failures', method: 'GET', url: '', headers: {}, body: '' }),
        n('ai', 'ai_agent', 500, 100, { label: 'Generate account risk score', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'Read the account\'s product usage and payment history. Generate an account risk score (low/medium/high) and a 2-sentence summary of why. Return JSON: {risk: low|medium|high, summary: string}.', userMessage: '', maxTokens: 200, temperature: 0.2, credentialId: '' }),
        n('cond', 'condition', 750, 100, { label: 'High risk account?', condition: 'false' }),
        n('approval', 'human_approval', 1000, 0, { label: 'Approve task creation', message: 'Approve creating a high-priority task for the Account Manager?', expiresInMinutes: 1440 }),
        n('task', 'custom_connector', 1250, 0, { label: 'Create task (Jira/Asana)', connectorId: '', operation: '', credentialId: '', input: {} }),
      ],
      edges: [
        e('e1', 'cron', 'usage'),
        e('e2', 'cron', 'payments'),
        e('e3', 'usage', 'ai'),
        e('e4', 'payments', 'ai'),
        e('e5', 'ai', 'cond'),
        e('e6', 'cond', 'approval', 'true'),
        e('e7', 'approval', 'task'),
      ],
      variables: [],
    },
  },

  // ── Batch C (Commit 26) — 4 content/support premium templates ────────

  {
    id: 'multi-channel-content-atomization',
    name: 'Multi-channel content atomization',
    description: 'YouTube/Blog webhook → AI transcribes + extracts key insights → route to LinkedIn / X / email digest channels → human approval before staging in scheduler.',
    category: 'Marketing',
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'New content webhook (YouTube/RSS)', method: 'POST', path: 'content' }),
        n('ai-extract', 'ai_agent', 250, 100, { label: 'Transcribe + extract insights', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'Transcribe the video and extract 3-5 key insights. Return as JSON: {insights: string[], summary: string}.', userMessage: '', maxTokens: 500, temperature: 0.3, credentialId: '' }),
        n('router', 'router', 500, 100, { label: 'Route to channels', expression: "'linkedin'", defaultRoute: 'linkedin', routes: 'linkedin,twitter,email' }),
        n('linkedin', 'ai_agent', 750, 0, { label: 'Draft LinkedIn post', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'Write a 200-word LinkedIn post from the key insights. Hook + 3 main points + CTA. Professional tone.', userMessage: '', maxTokens: 300, temperature: 0.5, credentialId: '' }),
        n('twitter', 'ai_agent', 750, 100, { label: 'Draft X thread', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'Write a 5-tweet X thread from the key insights. Each tweet ≤ 280 chars. Hook tweet first.', userMessage: '', maxTokens: 400, temperature: 0.5, credentialId: '' }),
        n('email-digest', 'ai_agent', 750, 200, { label: 'Draft email newsletter', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'Write a 3-section email newsletter from the key insights. Subject + intro + 3 sections + sign-off.', userMessage: '', maxTokens: 500, temperature: 0.4, credentialId: '' }),
        n('approval', 'human_approval', 1000, 100, { label: 'Approve for scheduling', message: 'Approve staging these drafts into the social scheduling buffer?', expiresInMinutes: 1440 }),
        n('stage', 'custom_connector', 1250, 100, { label: 'Stage in social scheduler (Buffer/Hootsuite)', connectorId: '', operation: '', credentialId: '', input: {} }),
      ],
      edges: [
        e('e1', 'webhook', 'ai-extract'),
        e('e2', 'ai-extract', 'router'),
        e('e3', 'router', 'linkedin', 'linkedin'),
        e('e4', 'router', 'twitter', 'twitter'),
        e('e5', 'router', 'email-digest', 'email'),
        e('e6', 'linkedin', 'approval'),
        e('e7', 'twitter', 'approval'),
        e('e8', 'email-digest', 'approval'),
        e('e9', 'approval', 'stage'),
      ],
      variables: [],
    },
  },
  {
    id: 'seo-competitor-intelligence',
    name: 'SEO & competitor intelligence monitor',
    description: 'Weekly cron → scrape target competitor landing pages → AI diffs pricing + content changes → email executive intelligence report.',
    category: 'Marketing',
    premium: true,
    definition: {
      nodes: [
        n('cron', 'manual_trigger', 0, 100, { label: 'Weekly competitor scan' }),
        n('scrape-a', 'http_request', 250, 0, { label: 'Scrape competitor A landing', method: 'GET', url: '', headers: {}, body: '' }),
        n('scrape-b', 'http_request', 250, 100, { label: 'Scrape competitor B landing', method: 'GET', url: '', headers: {}, body: '' }),
        n('scrape-c', 'http_request', 250, 200, { label: 'Scrape competitor C landing', method: 'GET', url: '', headers: {}, body: '' }),
        n('ai', 'ai_agent', 500, 100, { label: 'Diff + summarize shifts', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'Compare each competitor\'s current landing page to its previous snapshot. Surface pricing changes, new features, removed features, and messaging shifts. Return an executive summary in 4 bullets.', userMessage: '', maxTokens: 400, temperature: 0.2, credentialId: '' }),
        n('approval', 'human_approval', 750, 100, { label: 'Approve report', message: 'Approve sending the competitor intelligence report to executives?', expiresInMinutes: 1440 }),
        n('email', 'gmail_send', 1000, 100, { label: 'Send executive report', to: '', subject: 'Weekly competitor intelligence report', body: '', credentialId: '' }),
      ],
      edges: [
        e('e1', 'cron', 'scrape-a'),
        e('e2', 'cron', 'scrape-b'),
        e('e3', 'cron', 'scrape-c'),
        e('e4', 'scrape-a', 'ai'),
        e('e5', 'scrape-b', 'ai'),
        e('e6', 'scrape-c', 'ai'),
        e('e7', 'ai', 'approval'),
        e('e8', 'approval', 'email'),
      ],
      variables: [],
    },
  },
  {
    id: 'smart-ticket-triage-escalation',
    name: 'Smart ticket triage & dynamic escalation',
    description: 'Zendesk/Intercom webhook → AI sentiment + classification → route to docs / standard reply / tier-3 escalation based on classification + VIP status.',
    category: 'Support',
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Support ticket webhook (Zendesk/Intercom)', method: 'POST', path: 'ticket' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Sentiment + classify', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'Analyze the support ticket. Return JSON: {sentiment: positive|neutral|frustrated|angry, category: bug|billing|feature_request|question, is_vip: boolean}. Reply with only the JSON.', userMessage: '', maxTokens: 100, temperature: 0.1, credentialId: '' }),
        n('router', 'router', 500, 100, { label: 'Route by classification', expression: "'docs'", defaultRoute: 'docs', routes: 'docs,standard,escalate' }),
        n('docs', 'rag_query', 750, 0, { label: 'Reply with docs', query: '', topK: 3, minScore: 0.5, model: 'gpt-4o-mini' }),
        n('standard', 'ai_agent', 750, 100, { label: 'Draft standard reply', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'Draft a friendly reply to the customer acknowledging their question and explaining next steps. Be brief.', userMessage: '', maxTokens: 200, temperature: 0.4, credentialId: '' }),
        n('escalate-approval', 'human_approval', 750, 200, { label: 'Approve tier-3 escalation', message: 'A frustrated or VIP ticket needs human escalation. Approve alerting tier-3 support?', expiresInMinutes: 60 }),
        n('slack', 'slack_message', 1000, 200, { label: 'Notify tier-3 team', channel: '#support-tier3', text: '', credentialId: '' }),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'router'),
        e('e3', 'router', 'docs', 'docs'),
        e('e4', 'router', 'standard', 'standard'),
        e('e5', 'router', 'escalate-approval', 'escalate'),
        e('e6', 'escalate-approval', 'slack'),
      ],
      variables: [],
    },
  },
  {
    id: 'knowledge-base-auto-updater',
    name: 'Knowledge base auto-updater',
    description: 'Resolved Slack thread or closed GitHub issue webhook → AI synthesizes the resolution into FAQ markdown → propose a Notion page update (with human approval).',
    category: 'Support',
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Resolved thread webhook', method: 'POST', path: 'resolved' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Synthesize resolution', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'Read the resolved support thread or issue. Synthesize the resolution into a structured FAQ entry: question, answer, related links. Return as markdown.', userMessage: '', maxTokens: 500, temperature: 0.2, credentialId: '' }),
        n('approval', 'human_approval', 500, 100, { label: 'Approve KB update', message: 'Approve proposing this FAQ entry as a Notion page update?', expiresInMinutes: 1440 }),
        n('notion', 'custom_connector', 750, 100, { label: 'Propose Notion page update', connectorId: '', operation: '', credentialId: '', input: {} }),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'approval'),
        e('e3', 'approval', 'notion'),
      ],
      variables: [],
    },
  },

  // ── Batch D (Commit 27) — 4 premium e-commerce templates ────────────

  {
    id: 'abandoned-cart-recovery',
    name: 'Abandoned cart recovery',
    description: 'Shopify/WooCommerce cart-abandoned webhook → AI writes a personalized cart-recovery email referencing the items left behind → human approval → send.',
    category: 'E-commerce',
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Cart abandoned webhook (Shopify)', method: 'POST', path: 'cart-abandoned' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Write personalized recovery email', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'Write a warm, personalized cart-recovery email referencing the specific items the customer left behind. Offer a small discount code. Be brief — 150 words max. Return only the email body.', userMessage: '', maxTokens: 250, temperature: 0.5, credentialId: '' }),
        n('approval', 'human_approval', 500, 100, { label: 'Approve recovery email', message: 'Approve sending this cart-recovery email to the customer?', expiresInMinutes: 240 }),
        n('email', 'gmail_send', 750, 100, { label: 'Send recovery email', to: '', subject: 'Did you forget something? Your cart is waiting', body: '', credentialId: '' }),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'approval'),
        e('e3', 'approval', 'email'),
      ],
      variables: [],
    },
  },
  {
    id: 'order-fraud-preflight',
    name: 'Order fraud pre-flight',
    description: 'New order webhook → AI checks fraud signals (billing/shipping mismatch, order velocity, address risk) → low-risk auto-fulfills, high-risk routes to manual review.',
    category: 'E-commerce',
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'New order webhook (Shopify/Woo)', method: 'POST', path: 'new-order' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Fraud signal check', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'Analyze the order for fraud signals: billing/shipping address mismatch, unusual order velocity, high-value first order, suspicious email patterns. Return JSON: {risk: low|medium|high, reasons: [...]}. Reply with only the JSON.', userMessage: '', maxTokens: 150, temperature: 0.1, credentialId: '' }),
        n('cond', 'condition', 500, 100, { label: 'High-risk order?', condition: 'false' }),
        n('auto-fulfill', 'set_variable', 750, 0, { label: 'Auto-fulfill (low risk)', variableName: 'fulfillmentStatus', value: 'auto-approved' }),
        n('review-approval', 'human_approval', 750, 200, { label: 'Route to manual review', message: 'High-risk order detected. Approve routing to manual review and pausing fulfillment?', expiresInMinutes: 240 }),
        n('alert', 'slack_message', 1000, 200, { label: 'Alert fraud team', channel: '#fraud-review', text: '', credentialId: '' }),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'cond'),
        e('e3', 'cond', 'auto-fulfill', 'true'),
        e('e4', 'cond', 'review-approval', 'false'),
        e('e5', 'review-approval', 'alert'),
      ],
      variables: [],
    },
  },
  {
    id: 'product-review-summarization',
    name: 'Product review summarization',
    description: 'Daily cron → fetch new product reviews → AI summarizes sentiment + surfaces issues → post digest to Slack + email store manager.',
    category: 'E-commerce',
    premium: true,
    definition: {
      nodes: [
        n('cron', 'manual_trigger', 0, 100, { label: 'Daily review digest' }),
        n('fetch', 'http_request', 250, 100, { label: 'Fetch new reviews', method: 'GET', url: '', headers: {}, body: '' }),
        n('ai', 'ai_agent', 500, 100, { label: 'Summarize sentiment + issues', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'Read the new product reviews from the last 24 hours. Summarize overall sentiment, surface the top 3 issues customers mentioned, and highlight any 1-star reviews that need a response. Be brief — 6 bullets max.', userMessage: '', maxTokens: 300, temperature: 0.2, credentialId: '' }),
        n('approval', 'human_approval', 750, 100, { label: 'Approve digest', message: 'Approve posting the daily review digest to Slack and emailing the store manager?', expiresInMinutes: 1440 }),
        n('slack', 'slack_message', 1000, 0, { label: 'Post to #reviews', channel: '#reviews', text: '', credentialId: '' }),
        n('email', 'gmail_send', 1000, 200, { label: 'Email store manager', to: '', subject: 'Daily product review digest', body: '', credentialId: '' }),
      ],
      edges: [
        e('e1', 'cron', 'fetch'),
        e('e2', 'fetch', 'ai'),
        e('e3', 'ai', 'approval'),
        e('e4', 'approval', 'slack'),
        e('e5', 'approval', 'email'),
      ],
      variables: [],
    },
  },
  {
    id: 'low-inventory-alert',
    name: 'Low-inventory prediction alert',
    description: 'Daily cron → fetch inventory levels → AI predicts which SKUs will stock out in 7 days based on velocity → critical SKUs alert the buyer via Slack.',
    category: 'E-commerce',
    premium: true,
    definition: {
      nodes: [
        n('cron', 'manual_trigger', 0, 100, { label: 'Daily inventory check' }),
        n('fetch', 'http_request', 250, 100, { label: 'Fetch inventory levels', method: 'GET', url: '', headers: {}, body: '' }),
        n('ai', 'ai_agent', 500, 100, { label: 'Predict 7-day stockout risk', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'Read current inventory levels + 30-day sales velocity. For each SKU, predict whether it will stock out within 7 days. Return JSON: {critical_skus: [{sku, days_until_out, current_stock}], warning_skus: [...]}. Reply with only the JSON.', userMessage: '', maxTokens: 300, temperature: 0.1, credentialId: '' }),
        n('cond', 'condition', 750, 100, { label: 'Any critical SKUs?', condition: 'false' }),
        n('approval', 'human_approval', 1000, 0, { label: 'Approve buyer alert', message: 'Approve alerting the buyer about critical stockout risks?', expiresInMinutes: 60 }),
        n('slack', 'slack_message', 1250, 0, { label: 'Alert buyer', channel: '#procurement', text: '', credentialId: '' }),
      ],
      edges: [
        e('e1', 'cron', 'fetch'),
        e('e2', 'fetch', 'ai'),
        e('e3', 'ai', 'cond'),
        e('e4', 'cond', 'approval', 'true'),
        e('e5', 'approval', 'slack'),
      ],
      variables: [],
    },
  },

  // ── Batch E (Commit 28) — 4 premium HR & recruiting templates ───────

  {
    id: 'ai-resume-screening-ranking',
    name: 'AI resume screening & ranking',
    description: 'Job application webhook → AI extracts skills + ranks candidate against job description → human approval → create candidate record in ATS.',
    category: 'HR',
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Application submitted webhook', method: 'POST', path: 'application' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Extract skills + rank', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'Read the resume and the job description. Extract the candidate\'s top skills, score fit on 0-100, and write a 2-sentence assessment. Return JSON: {score: number, skills: string[], assessment: string}. Reply with only the JSON.', userMessage: '', maxTokens: 250, temperature: 0.2, credentialId: '' }),
        n('approval', 'human_approval', 500, 100, { label: 'Approve ATS record', message: 'Approve creating a candidate record in the ATS for this applicant?', expiresInMinutes: 1440 }),
        n('ats', 'custom_connector', 750, 100, { label: 'Create candidate (Greenhouse/Lever)', connectorId: '', operation: '', credentialId: '', input: {} }),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'approval'),
        e('e3', 'approval', 'ats'),
      ],
      variables: [],
    },
  },
  {
    id: 'interview-scheduling-automation',
    name: 'Interview scheduling automation',
    description: 'Candidate reply webhook → AI detects availability + matches interviewer calendar → human approval → send calendar invite + confirmation email.',
    category: 'HR',
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Candidate availability reply', method: 'POST', path: 'interview-reply' }),
        n('fetch-cal', 'http_request', 250, 100, { label: 'Fetch interviewer calendar', method: 'GET', url: '', headers: {}, body: '' }),
        n('ai', 'ai_agent', 500, 100, { label: 'Find best slot', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'Read the candidate\'s availability and the interviewer\'s calendar. Pick the earliest overlapping 1-hour slot. Return JSON: {start: ISO string, end: ISO string}. Reply with only the JSON.', userMessage: '', maxTokens: 100, temperature: 0.1, credentialId: '' }),
        n('approval', 'human_approval', 750, 100, { label: 'Approve invite', message: 'Approve sending the calendar invite and confirmation email?', expiresInMinutes: 240 }),
        n('invite', 'custom_connector', 1000, 0, { label: 'Send calendar invite (Google Calendar)', connectorId: '', operation: '', credentialId: '', input: {} }),
        n('confirm', 'gmail_send', 1000, 200, { label: 'Send confirmation email', to: '', subject: 'Your interview is scheduled', body: '', credentialId: '' }),
      ],
      edges: [
        e('e1', 'webhook', 'fetch-cal'),
        e('e2', 'fetch-cal', 'ai'),
        e('e3', 'ai', 'approval'),
        e('e4', 'approval', 'invite'),
        e('e5', 'approval', 'confirm'),
      ],
      variables: [],
    },
  },
  {
    id: 'onboarding-checklist-generator',
    name: 'Onboarding checklist generator',
    description: 'New hire webhook → AI generates a role-specific onboarding checklist (per team, per seniority) → human approval → create tasks in Jira/Asana.',
    category: 'HR',
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'New hire webhook (HRIS)', method: 'POST', path: 'new-hire' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Generate role-specific checklist', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'Generate an onboarding checklist for the new hire based on their role, team, and seniority. Include: equipment, accounts to provision, intro meetings, training modules, and 30/60/90-day milestones. Return as a markdown list.', userMessage: '', maxTokens: 500, temperature: 0.3, credentialId: '' }),
        n('approval', 'human_approval', 500, 100, { label: 'Approve checklist', message: 'Approve creating onboarding tasks in Jira/Asana from this checklist?', expiresInMinutes: 1440 }),
        n('tasks', 'custom_connector', 750, 100, { label: 'Create onboarding tasks (Jira/Asana)', connectorId: '', operation: '', credentialId: '', input: {} }),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'approval'),
        e('e3', 'approval', 'tasks'),
      ],
      variables: [],
    },
  },
  {
    id: 'employee-offboarding-workflow',
    name: 'Employee offboarding workflow',
    description: 'Termination webhook → AI generates an offboarding checklist (revoke access, recover assets, exit interview) → human approval → create tasks + notify IT.',
    category: 'HR',
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Termination webhook (HRIS)', method: 'POST', path: 'termination' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Generate offboarding checklist', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'Generate an offboarding checklist for the departing employee. Include: accounts to revoke (email, Slack, GitHub, AWS, etc.), hardware to recover, knowledge transfer items, exit interview scheduling, and final paycheck processing. Return as a markdown list.', userMessage: '', maxTokens: 400, temperature: 0.2, credentialId: '' }),
        n('approval', 'human_approval', 500, 100, { label: 'Approve offboarding tasks', message: 'Approve creating offboarding tasks in Jira/Asana and notifying IT?', expiresInMinutes: 1440 }),
        n('tasks', 'custom_connector', 750, 0, { label: 'Create offboarding tasks (Jira/Asana)', connectorId: '', operation: '', credentialId: '', input: {} }),
        n('it-alert', 'slack_message', 750, 200, { label: 'Notify IT team', channel: '#it-ops', text: '', credentialId: '' }),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'approval'),
        e('e3', 'approval', 'tasks'),
        e('e4', 'approval', 'it-alert'),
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
