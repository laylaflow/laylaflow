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
  /**
   * Example input the template's references and expressions were written
   * against: the JSON a webhook receives, or the input a manual run is given.
   * Tests run every router and condition against it.
   */
  sampleInput?: Record<string, unknown>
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
 * Expression helpers. Templates must not hardcode a branch, so routers and
 * conditions read what an earlier step produced. Expressions are evaluated by
 * the safe evaluator (no `??`; use `||`).
 */
/** The first label that appears in the value, in the order given, else `fallback`. */
const labelIn = (expr: string, labels: string[], fallback: string) =>
  `[${labels.map(l => `'${l}'`).join(', ')}].find(l => String(${expr}).toLowerCase().includes(l)) || '${fallback}'`
/** The label an AI step replied with. Tolerates punctuation and extra words. */
const aiLabel = (id: string, labels: string[], fallback: string) => labelIn(`$["${id}"].response`, labels, fallback)
/** True when the AI step's reply contains the word. */
const aiSays = (id: string, word: string) => `String($["${id}"].response).toLowerCase().includes('${word}')`
/**
 * The JSON an AI step returned, tolerating a markdown code fence. If the reply
 * is not JSON the step fails the run instead of guessing, which is the safe
 * outcome for risk and money checks.
 */
const aiJson = (id: string) =>
  `JSON.parse(String($["${id}"].response).replaceAll('\`\`\`json', '').replaceAll('\`\`\`', '').trim())`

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
    sampleInput: { service: 'api', severity: 'high', message: 'Error rate above 5%' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Webhook Trigger', method: 'POST', path: 'alert' }),
        n('set-var', 'set_variable', 250, 100, { label: 'Format message', variableName: 'message', value: 'Alert received: {{ webhook.trigger }}' }),
        n('approval', 'human_approval', 500, 100, { label: 'Approve Slack send', message: 'Approve sending this alert to Slack?', expiresInMinutes: 1440 }),
        n('slack', 'slack_message', 750, 100, { label: 'Send Slack Message', channel: '#alerts', text: '{{ set-var.value }}', credentialId: '' }),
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
    sampleInput: { text: 'Our production database is down and customers cannot log in' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Webhook Trigger', method: 'POST', path: 'classify' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Classify text', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'Classify the input into one of: urgent, normal, low. Reply with just the label.', userMessage: 'Text to classify:\n{{ webhook.trigger }}', maxTokens: 100, temperature: 0.1, credentialId: '' }),
        n('router', 'router', 500, 100, { label: 'Route by label', expression: aiLabel('ai', ['urgent', 'normal', 'low'], 'normal'), defaultRoute: 'normal', routes: 'urgent,normal,low' }),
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
    sampleInput: { title: 'Crash on login', body: 'The app crashes when I tap Sign in on Android 14.' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Issue webhook', method: 'POST', path: 'issue' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Summarize issue', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'Summarize the GitHub issue in 2 sentences.', userMessage: 'GitHub issue:\n{{ webhook.trigger }}', maxTokens: 200, temperature: 0.2, credentialId: '' }),
        n('set-var', 'set_variable', 500, 100, { label: 'Store summary', variableName: 'summary', value: '{{ ai.response }}' }),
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
    description: 'Run manually with the emails to summarize (an "emails" field), get a 3-bullet digest, and send it to Slack (with approval).',
    category: 'Productivity',
    sampleInput: { emails: 'From Ana: invoice attached. From Dev team: build is green. From HR: holiday schedule.' },
    definition: {
      nodes: [
        n('manual', 'manual_trigger', 0, 100, { label: 'Daily digest' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Summarize inbox', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'Summarize today\'s email inbox into a 3-bullet digest.', userMessage: 'Emails:\n{{ manual.trigger.emails }}', maxTokens: 300, temperature: 0.3, credentialId: '' }),
        n('approval', 'human_approval', 500, 100, { label: 'Approve digest', message: 'Approve sending the digest to Slack?', expiresInMinutes: 60 }),
        n('slack', 'slack_message', 750, 100, { label: 'Post digest', channel: '#daily-digest', text: '{{ ai.response }}', credentialId: '' }),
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
    description: 'Run manually with a question (a "question" field), query the knowledge base, and keep the answer. Sources stay on the query step.',
    category: 'AI',
    sampleInput: { question: 'What is our refund policy?' },
    definition: {
      nodes: [
        n('manual', 'manual_trigger', 0, 100, { label: 'Manual query' }),
        n('rag', 'rag_query', 250, 100, { label: 'Query knowledge base', query: '{{ manual.trigger.question }}', topK: 5, minScore: 0.5, model: 'gpt-4o-mini' }),
        n('set-var', 'set_variable', 500, 100, { label: 'Store answer', variableName: 'answer', value: '{{ rag.answer }}' }),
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
    description: 'Run manually with an "items" array, read it, pick out the count and first item, and aggregate the list.',
    category: 'Logic',
    sampleInput: { items: [{ name: 'A', amount: 10 }, { name: 'B', amount: 20 }] },
    definition: {
      nodes: [
        n('manual', 'manual_trigger', 0, 100, { label: 'Batch start' }),
        n('iterator', 'iterator', 250, 100, { label: 'Iterate items', items: '$["manual"].trigger.items || []' }),
        n('mapper', 'mapper', 500, 100, { label: 'Map fields', input: '$["iterator"]', mapping: '{"count": "count", "first": "first"}' }),
        n('aggregator', 'aggregator', 750, 100, { label: 'Aggregate results', source: '$["iterator"].items', groupBy: '' }),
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
    sampleInput: { type: 'payment_intent.succeeded', amount: 4900, currency: 'usd', customer_email: 'ana@example.com' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Stripe webhook', method: 'POST', path: 'stripe' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Summarize payment', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'Summarize the Stripe payment in one sentence, including customer email and amount.', userMessage: 'Stripe payment event:\n{{ webhook.trigger }}', maxTokens: 100, temperature: 0.2, credentialId: '' }),
        n('approval', 'human_approval', 500, 100, { label: 'Approve alert', message: 'Approve posting this payment summary to Slack?', expiresInMinutes: 60 }),
        n('slack', 'slack_message', 750, 100, { label: 'Post to #sales', channel: '#sales', text: '{{ ai.response }}', credentialId: '' }),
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
    sampleInput: { name: 'Ana', email: 'ana@example.com', message: 'Hello' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Typeform webhook', method: 'POST', path: 'typeform' }),
        n('set-var', 'set_variable', 250, 100, { label: 'Store submission', variableName: 'submission', value: '{{ webhook.trigger }}' }),
        n('approval', 'human_approval', 500, 100, { label: 'Approve reply', message: 'Approve sending the confirmation email?', expiresInMinutes: 1440 }),
        n('email', 'gmail_send', 750, 100, { label: 'Send confirmation', to: '', subject: 'Thanks for your submission!', body: 'Thank you for your submission. We have received it and will be in touch shortly.', credentialId: '' }),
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
    sampleInput: { invitee: 'Ana', event: 'Intro call', start_time: '2026-12-01T10:00:00Z' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Calendly webhook', method: 'POST', path: 'calendly' }),
        n('set-var', 'set_variable', 250, 100, { label: 'Extract event details', variableName: 'event', value: '{{ webhook.trigger }}' }),
        n('approval', 'human_approval', 500, 100, { label: 'Approve reminder', message: 'Approve posting the booking reminder to Slack?', expiresInMinutes: 60 }),
        n('slack', 'slack_message', 750, 100, { label: 'Post to #meetings', channel: '#meetings', text: 'New booking: {{ set-var.value }}', credentialId: '' }),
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
    sampleInput: { title: 'Add retry to uploads', diff: '+ retry(upload, 3)' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'PR webhook', method: 'POST', path: 'pr' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Summarize diff', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'Summarize the GitHub PR diff in 3 bullets, focusing on the biggest changes.', userMessage: 'Pull request:\n{{ webhook.trigger }}', maxTokens: 200, temperature: 0.2, credentialId: '' }),
        n('set-var', 'set_variable', 500, 100, { label: 'Store summary', variableName: 'prSummary', value: '{{ ai.response }}' }),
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
    sampleInput: { subject: 'Cannot log in', body: 'Locked out of my account since this morning' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Ticket webhook', method: 'POST', path: 'ticket' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Classify urgency', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'Classify the support ticket as urgent, normal, or low. Reply with just the label.', userMessage: 'Support ticket:\n{{ webhook.trigger }}', maxTokens: 10, temperature: 0.1, credentialId: '' }),
        n('router', 'router', 500, 100, { label: 'Route by urgency', expression: aiLabel('ai', ['urgent', 'normal', 'low'], 'normal'), defaultRoute: 'normal', routes: 'urgent,normal,low' }),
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
    sampleInput: {},
    definition: {
      nodes: [
        n('manual', 'manual_trigger', 0, 100, { label: 'Manual start' }),
        n('http', 'http_request', 250, 100, { label: 'Fetch data', method: 'GET', url: '', headers: {}, body: '' }),
        n('mapper', 'mapper', 500, 100, { label: 'Map fields', input: '$["http"]', mapping: '{"status": "status", "data": "data"}' }),
        n('set-var', 'set_variable', 750, 100, { label: 'Store result', variableName: 'result', value: '{{ mapper.result }}' }),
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
    sampleInput: { command: '/ask', text: 'What is our standup time?' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Slash command webhook', method: 'POST', path: 'slack-command' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Generate response', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a helpful assistant responding to a Slack slash command. Be brief.', userMessage: 'Slack command:\n{{ webhook.trigger }}', maxTokens: 200, temperature: 0.4, credentialId: '' }),
        n('set-var', 'set_variable', 500, 100, { label: 'Store response', variableName: 'response', value: '{{ ai.response }}' }),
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
    description: 'Run manually with a question (a "question" field), query the knowledge base, and keep the answer. Sources stay on the query step.',
    category: 'AI',
    sampleInput: { question: 'How do I reset my password?' },
    definition: {
      nodes: [
        n('manual', 'manual_trigger', 0, 100, { label: 'Ask a question' }),
        n('rag', 'rag_query', 250, 100, { label: 'Query KB', query: '{{ manual.trigger.question }}', topK: 5, minScore: 0.5, model: 'gpt-4o-mini' }),
        n('set-var', 'set_variable', 500, 100, { label: 'Store answer', variableName: 'answer', value: '{{ rag.answer }}' }),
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
    description: 'Run manually with "notify" and "message" fields. If notify is true, wait 60s, then send the message to Slack (with approval).',
    category: 'Logic',
    sampleInput: { notify: true, message: 'Deployment finished' },
    definition: {
      nodes: [
        n('manual', 'manual_trigger', 0, 100, { label: 'Manual start' }),
        n('cond', 'condition', 250, 100, { label: 'Should notify?', condition: 'Boolean($["manual"].trigger.notify)' }),
        n('delay', 'delay', 500, 0, { label: 'Wait 60s', seconds: 60 }),
        n('approval', 'human_approval', 750, 0, { label: 'Approve notify', message: 'Approve sending the notification?', expiresInMinutes: 60 }),
        n('slack', 'slack_message', 1000, 0, { label: 'Send notification', channel: '#general', text: '{{ manual.trigger.message }}', credentialId: '' }),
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
    sampleInput: { text: 'Please cancel my subscription' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Webhook', method: 'POST', path: 'classify' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Classify', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'Classify the input into a single label. Reply with just the label.', userMessage: 'Input to classify:\n{{ webhook.trigger }}', maxTokens: 20, temperature: 0.1, credentialId: '' }),
        n('set-var', 'set_variable', 500, 100, { label: 'Store label', variableName: 'label', value: '{{ ai.response }}' }),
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
    sampleInput: {},
    definition: {
      nodes: [
        n('manual', 'manual_trigger', 0, 100, { label: 'Orchestrate' }),
        n('sub', 'sub_workflow', 250, 100, { label: 'Run sub-workflow', workflowId: '' }),
        n('set-var', 'set_variable', 500, 100, { label: 'Store output', variableName: 'childOutput', value: '{{ sub.context }}' }),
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
    description: 'Run manually with an "items" array, group the items by their "category" field, and store the groups.',
    category: 'Logic',
    sampleInput: { items: [{ category: 'food', amount: 12 }, { category: 'food', amount: 8 }, { category: 'travel', amount: 90 }] },
    definition: {
      nodes: [
        n('manual', 'manual_trigger', 0, 100, { label: 'Manual start' }),
        n('iterator', 'iterator', 250, 100, { label: 'Iterate items', items: '$["manual"].trigger.items || []' }),
        n('agg', 'aggregator', 500, 100, { label: 'Aggregate by group', source: '$["iterator"].items', groupBy: 'category' }),
        n('set-var', 'set_variable', 750, 100, { label: 'Store stats', variableName: 'stats', value: '{{ agg.groups }}' }),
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
    description: 'Run manually with a "route" field (primary, secondary or tertiary). The router sends the run down that branch.',
    category: 'Logic',
    sampleInput: { route: 'secondary' },
    definition: {
      nodes: [
        n('manual', 'manual_trigger', 0, 100, { label: 'Manual start' }),
        n('router', 'router', 250, 100, { label: 'Route by priority', expression: labelIn('$["manual"].trigger.route', ['primary', 'secondary', 'tertiary'], 'primary'), defaultRoute: 'primary', routes: 'primary,secondary,tertiary' }),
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
    sampleInput: { content: 'Check out my new blog post about gardening' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Content webhook', method: 'POST', path: 'moderate' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Moderate content', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'Decide if the user content is safe or unsafe. Reply with just the label.', userMessage: 'User content:\n{{ webhook.trigger }}', maxTokens: 10, temperature: 0.1, credentialId: '' }),
        n('cond', 'condition', 500, 100, { label: 'Is unsafe?', condition: aiSays('ai', 'unsafe') }),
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
    sampleInput: { error: 'TimeoutError in checkout', service: 'checkout', env: 'production' },
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Error webhook (Sentry/PagerDuty)', method: 'POST', path: 'incident' }),
        n('logs', 'http_request', 250, 0, { label: 'Fetch recent logs', method: 'GET', url: '', headers: {}, body: '' }),
        n('commits', 'http_request', 250, 200, { label: 'Fetch recent commits', method: 'GET', url: '', headers: {}, body: '' }),
        n('ai', 'ai_agent', 500, 100, { label: 'Propose root cause', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are an incident responder. Read the error logs and recent commits, then propose the most likely root cause and a candidate fix as a small code block.', userMessage: 'Error event:\n{{ webhook.trigger }}\n\nLogs:\n{{ logs.data }}\n\nRecent commits:\n{{ commits.data }}', maxTokens: 400, temperature: 0.2, credentialId: '' }),
        n('approval', 'human_approval', 750, 100, { label: 'Approve incident summary', message: 'Approve posting the root-cause summary to the incident channel?', expiresInMinutes: 60 }),
        n('slack', 'slack_message', 1000, 100, { label: 'Post to #incidents', channel: '#incidents', text: '{{ ai.response }}', credentialId: '' }),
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
    sampleInput: { repository: 'acme/api', pull_request: 42, branch: 'feature/login' },
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'PR opened webhook', method: 'POST', path: 'pr-opened' }),
        n('scan', 'http_request', 250, 100, { label: 'Run security scan', method: 'POST', url: '', headers: {}, body: '{{ webhook.trigger }}' }),
        n('ai', 'ai_agent', 500, 100, { label: 'Analyze findings', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'Analyze the security scan results. List the most critical findings and propose concrete remediation steps for each.', userMessage: 'Security scan results:\n{{ scan.data }}', maxTokens: 400, temperature: 0.2, credentialId: '' }),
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
    sampleInput: {},
    premium: true,
    definition: {
      nodes: [
        n('cron', 'manual_trigger', 0, 100, { label: 'Daily cost check' }),
        n('openai-logs', 'http_request', 250, 0, { label: 'Fetch OpenAI usage', method: 'GET', url: '', headers: {}, body: '' }),
        n('anthropic-logs', 'http_request', 250, 100, { label: 'Fetch Anthropic usage', method: 'GET', url: '', headers: {}, body: '' }),
        n('anthropic-logs-2', 'http_request', 250, 200, { label: 'Fetch Gemini usage', method: 'GET', url: '', headers: {}, body: '' }),
        n('ai', 'ai_agent', 500, 100, { label: 'Compute cost velocity', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'Compare today\'s LLM token cost to the 7-day rolling average. Return a JSON object with: today_usd, average_usd, percent_change. Reply with only the JSON.', userMessage: 'OpenAI usage:\n{{ openai-logs.data }}\n\nAnthropic usage:\n{{ anthropic-logs.data }}\n\nAnthropic usage (second source):\n{{ anthropic-logs-2.data }}', maxTokens: 100, temperature: 0.1, credentialId: '' }),
        n('cond', 'condition', 750, 100, { label: 'Spike > 20%?', condition: `Number(${aiJson('ai')}.percent_change) > 20` }),
        n('approval', 'human_approval', 1000, 0, { label: 'Approve alert', message: 'Approve sending the cost-spike alert to the engineering lead?', expiresInMinutes: 60 }),
        n('slack', 'slack_message', 1250, 0, { label: 'Alert engineering lead', channel: '#eng-alerts', text: 'LLM cost spike detected:\n{{ ai.response }}', credentialId: '' }),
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
    sampleInput: { file_name: 'invoice-1001.pdf', text: 'Acme Ltd invoice INV-1001. Subtotal 100.00 Tax 10.00 Total 110.00' },
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'File received webhook', method: 'POST', path: 'invoice' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Extract invoice fields', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'Extract from the document: vendor_name, invoice_number, line_items (array), tax_id, subtotal, tax, total. Return as JSON.', userMessage: 'Document:\n{{ webhook.trigger }}', maxTokens: 600, temperature: 0.1, credentialId: '' }),
        n('store', 'set_variable', 500, 100, { label: 'Store extracted data', variableName: 'invoiceData', value: '{{ ai.response }}' }),
        n('cond', 'condition', 750, 100, { label: 'Totals match?', condition: `Math.abs(Number(${aiJson('ai')}.subtotal) + Number(${aiJson('ai')}.tax) - Number(${aiJson('ai')}.total)) <= 0.01` }),
        n('approval', 'human_approval', 1000, 0, { label: 'Approve expense write', message: 'Approve pushing this invoice into the expense system?', expiresInMinutes: 1440 }),
        n('expense', 'custom_connector', 1250, 0, { label: 'Push to QuickBooks/Xero', connectorId: '', operation: '', credentialId: '', input: {} }),
        n('alert-approval', 'human_approval', 1000, 200, { label: 'Approve discrepancy alert', message: 'A discrepancy was detected. Approve sending the alert to #finance?', expiresInMinutes: 60 }),
        n('alert', 'slack_message', 1250, 200, { label: 'Discrepancy alert', channel: '#finance', text: 'Invoice totals do not add up:\n{{ ai.response }}', credentialId: '' }),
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
    description: 'New vendor invoice webhook (with an "amount" field) → match against purchase orders → AI security check → every payment needs a human to approve it first: Finance for invoices under $1k with low risk, the CFO for everything else.',
    category: 'Finance',
    sampleInput: { vendor: 'Acme Ltd', invoice_number: 'INV-1001', amount: 450 },
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'New vendor invoice', method: 'POST', path: 'vendor-invoice' }),
        n('po-match', 'http_request', 250, 100, { label: 'Match against POs', method: 'GET', url: '', headers: {}, body: '' }),
        n('ai', 'ai_agent', 500, 100, { label: 'Security check', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'Check the vendor invoice for fraud signals: domain mismatch, banking irregularities, duplicate invoice numbers. Return JSON: {risk: low|medium|high, reasons: [...]}.', userMessage: 'Vendor invoice:\n{{ webhook.trigger }}\n\nMatching purchase order:\n{{ po-match.data }}', maxTokens: 200, temperature: 0.1, credentialId: '' }),
        n('cond', 'condition', 750, 100, { label: 'Under $1k and low risk?', condition: `Number($["webhook"].trigger.amount) < 1000 && String(${aiJson('ai')}.risk).toLowerCase() === 'low'` }),
        n('standard-approval', 'human_approval', 1000, 0, { label: 'Finance approval', message: 'Approve this vendor invoice for payment?\n\nInvoice:\n{{ webhook.trigger }}\n\nSecurity check:\n{{ ai.response }}', expiresInMinutes: 1440 }),
        n('approval', 'human_approval', 1000, 200, { label: 'CFO approval', message: 'This invoice is $1k or more, or the security check found risk. Approve it for payment?\n\nInvoice:\n{{ webhook.trigger }}\n\nSecurity check:\n{{ ai.response }}', expiresInMinutes: 1440 }),
        n('pay', 'custom_connector', 1250, 100, { label: 'Issue payment', connectorId: '', operation: '', credentialId: '', input: {} }),
      ],
      edges: [
        e('e1', 'webhook', 'po-match'),
        e('e2', 'po-match', 'ai'),
        e('e3', 'ai', 'cond'),
        e('e4', 'cond', 'standard-approval', 'true'),
        e('e5', 'cond', 'approval', 'false'),
        e('e6', 'standard-approval', 'pay'),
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
    sampleInput: { name: 'Ana', company: 'Acme Ltd', email: 'ana@acme.example', budget: '50k' },
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Form submission webhook', method: 'POST', path: 'lead' }),
        n('fetch', 'http_request', 250, 100, { label: 'Fetch domain data', method: 'GET', url: '', headers: {}, body: '' }),
        n('ai', 'ai_agent', 500, 100, { label: 'Research + score lead', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'Research the company from the form submission. Score lead fit on 0-100 based on industry, size, and budget signals. Return JSON: {score: number, summary: string}.', userMessage: 'Form submission:\n{{ webhook.trigger }}\n\nCompany data:\n{{ fetch.data }}', maxTokens: 200, temperature: 0.2, credentialId: '' }),
        n('approval', 'human_approval', 750, 100, { label: 'Approve CRM write', message: 'Approve creating a CRM record for this lead?', expiresInMinutes: 1440 }),
        n('crm', 'custom_connector', 1000, 100, { label: 'Create CRM record (HubSpot/Salesforce)', connectorId: '', operation: '', credentialId: '', input: {} }),
        n('cond', 'condition', 1250, 100, { label: 'High-value lead?', condition: `Number(${aiJson('ai')}.score) >= 70` }),
        n('alert-approval', 'human_approval', 1500, 0, { label: 'Approve rep alert', message: 'Approve routing this high-value lead directly to a rep\'s Slack?', expiresInMinutes: 60 }),
        n('slack', 'slack_message', 1750, 0, { label: 'Notify sales rep', channel: '#sales', text: 'High-value lead:\n{{ ai.response }}', credentialId: '' }),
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
    description: 'Inbound sales email webhook (with from, subject and body fields) → query knowledge base for technical answers → AI drafts personalized reply → human approval before sending.',
    category: 'Sales',
    sampleInput: { from: 'prospect@example.com', subject: 'Pricing and SSO', body: 'Do you support SSO, and what does the team plan cost?' },
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Inbound sales email webhook', method: 'POST', path: 'sales-email' }),
        n('rag', 'rag_query', 250, 100, { label: 'Query product KB', query: '{{ webhook.trigger.body }}', topK: 5, minScore: 0.5, model: 'gpt-4o-mini' }),
        n('ai', 'ai_agent', 500, 100, { label: 'Draft personalized reply', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'Read the inbound email + KB context. Draft a personalized technical reply that addresses the prospect\'s question and proposes a 15-minute call. Be brief and warm.', userMessage: 'Inbound email:\n{{ webhook.trigger }}\n\nKnowledge base answer:\n{{ rag.answer }}', maxTokens: 400, temperature: 0.4, credentialId: '' }),
        n('approval', 'human_approval', 750, 100, { label: 'Approve reply', message: 'Approve sending this reply to the prospect?', expiresInMinutes: 1440 }),
        n('email', 'gmail_send', 1000, 100, { label: 'Send reply', to: '{{ webhook.trigger.from }}', subject: 'Re: {{ webhook.trigger.subject }}', body: '{{ ai.response }}', credentialId: '' }),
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
    sampleInput: {},
    premium: true,
    definition: {
      nodes: [
        n('cron', 'manual_trigger', 0, 100, { label: 'Daily account check' }),
        n('usage', 'http_request', 250, 0, { label: 'Fetch product usage', method: 'GET', url: '', headers: {}, body: '' }),
        n('payments', 'http_request', 250, 200, { label: 'Fetch payment failures', method: 'GET', url: '', headers: {}, body: '' }),
        n('ai', 'ai_agent', 500, 100, { label: 'Generate account risk score', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'Read the account\'s product usage and payment history. Generate an account risk score (low/medium/high) and a 2-sentence summary of why. Return JSON: {risk: low|medium|high, summary: string}.', userMessage: 'Product usage:\n{{ usage.data }}\n\nPayment history:\n{{ payments.data }}', maxTokens: 200, temperature: 0.2, credentialId: '' }),
        n('cond', 'condition', 750, 100, { label: 'High risk account?', condition: `String(${aiJson('ai')}.risk).toLowerCase() === 'high'` }),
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
    description: 'YouTube/Blog webhook (with a "channel" field: linkedin, twitter or email) → AI extracts key insights → writes the draft for that channel → human approval before staging in the scheduler.',
    category: 'Marketing',
    sampleInput: { title: 'Launch recap', transcript: 'We shipped three features this quarter...', channel: 'twitter' },
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'New content webhook (YouTube/RSS)', method: 'POST', path: 'content' }),
        n('ai-extract', 'ai_agent', 250, 100, { label: 'Transcribe + extract insights', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'Transcribe the video and extract 3-5 key insights. Return as JSON: {insights: string[], summary: string}.', userMessage: 'Content:\n{{ webhook.trigger }}', maxTokens: 500, temperature: 0.3, credentialId: '' }),
        n('router', 'router', 500, 100, { label: 'Route to channels', expression: labelIn('$["webhook"].trigger.channel', ['linkedin', 'twitter', 'email'], 'linkedin'), defaultRoute: 'linkedin', routes: 'linkedin,twitter,email' }),
        n('linkedin', 'ai_agent', 750, 0, { label: 'Draft LinkedIn post', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'Write a 200-word LinkedIn post from the key insights. Hook + 3 main points + CTA. Professional tone.', userMessage: 'Key insights:\n{{ ai-extract.response }}', maxTokens: 300, temperature: 0.5, credentialId: '' }),
        n('twitter', 'ai_agent', 750, 100, { label: 'Draft X thread', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'Write a 5-tweet X thread from the key insights. Each tweet ≤ 280 chars. Hook tweet first.', userMessage: 'Key insights:\n{{ ai-extract.response }}', maxTokens: 400, temperature: 0.5, credentialId: '' }),
        n('email-digest', 'ai_agent', 750, 200, { label: 'Draft email newsletter', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'Write a 3-section email newsletter from the key insights. Subject + intro + 3 sections + sign-off.', userMessage: 'Key insights:\n{{ ai-extract.response }}', maxTokens: 500, temperature: 0.4, credentialId: '' }),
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
    description: 'Weekly cron → scrape target competitor landing pages → AI summarizes pricing, features and messaging → email executive intelligence report.',
    category: 'Marketing',
    sampleInput: {},
    premium: true,
    definition: {
      nodes: [
        n('cron', 'manual_trigger', 0, 100, { label: 'Weekly competitor scan' }),
        n('scrape-a', 'http_request', 250, 0, { label: 'Scrape competitor A landing', method: 'GET', url: '', headers: {}, body: '' }),
        n('scrape-b', 'http_request', 250, 100, { label: 'Scrape competitor B landing', method: 'GET', url: '', headers: {}, body: '' }),
        n('scrape-c', 'http_request', 250, 200, { label: 'Scrape competitor C landing', method: 'GET', url: '', headers: {}, body: '' }),
        n('ai', 'ai_agent', 500, 100, { label: 'Diff + summarize shifts', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'Summarize each competitor\'s current landing page: pricing, key features, and messaging. Call out how they differ from each other. Return an executive summary in 4 bullets.', userMessage: 'Competitor A:\n{{ scrape-a.data }}\n\nCompetitor B:\n{{ scrape-b.data }}\n\nCompetitor C:\n{{ scrape-c.data }}', maxTokens: 400, temperature: 0.2, credentialId: '' }),
        n('approval', 'human_approval', 750, 100, { label: 'Approve report', message: 'Approve sending the competitor intelligence report to executives?', expiresInMinutes: 1440 }),
        n('email', 'gmail_send', 1000, 100, { label: 'Send executive report', to: '', subject: 'Weekly competitor intelligence report', body: '{{ ai.response }}', credentialId: '' }),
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
    description: 'Zendesk/Intercom webhook (with a "body" field) → AI sentiment + classification → route to docs / standard reply / tier-3 escalation based on classification + VIP status.',
    category: 'Support',
    sampleInput: { subject: 'Where is my invoice?', body: 'How do I download last month\'s invoice?' },
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Support ticket webhook (Zendesk/Intercom)', method: 'POST', path: 'ticket' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Sentiment + classify', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'Analyze the support ticket. Return JSON: {sentiment: positive|neutral|frustrated|angry, category: bug|billing|feature_request|question, is_vip: boolean}. Reply with only the JSON.', userMessage: 'Support ticket:\n{{ webhook.trigger }}', maxTokens: 100, temperature: 0.1, credentialId: '' }),
        n('router', 'router', 500, 100, { label: 'Route by classification', expression: `${aiJson('ai')}.is_vip === true || ['frustrated', 'angry'].includes(String(${aiJson('ai')}.sentiment).toLowerCase()) ? 'escalate' : String(${aiJson('ai')}.category).toLowerCase() === 'question' ? 'docs' : 'standard'`, defaultRoute: 'docs', routes: 'docs,standard,escalate' }),
        n('docs', 'rag_query', 750, 0, { label: 'Reply with docs', query: '{{ webhook.trigger.body }}', topK: 3, minScore: 0.5, model: 'gpt-4o-mini' }),
        n('standard', 'ai_agent', 750, 100, { label: 'Draft standard reply', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'Draft a friendly reply to the customer acknowledging their question and explaining next steps. Be brief.', userMessage: 'Support ticket:\n{{ webhook.trigger }}', maxTokens: 200, temperature: 0.4, credentialId: '' }),
        n('escalate-approval', 'human_approval', 750, 200, { label: 'Approve tier-3 escalation', message: 'A frustrated or VIP ticket needs human escalation. Approve alerting tier-3 support?', expiresInMinutes: 60 }),
        n('slack', 'slack_message', 1000, 200, { label: 'Notify tier-3 team', channel: '#support-tier3', text: 'Ticket needs escalation:\n{{ ai.response }}', credentialId: '' }),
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
    sampleInput: { title: 'Login loop on Safari', resolution: 'Cleared cookies and updated to v2.3' },
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Resolved thread webhook', method: 'POST', path: 'resolved' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Synthesize resolution', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'Read the resolved support thread or issue. Synthesize the resolution into a structured FAQ entry: question, answer, related links. Return as markdown.', userMessage: 'Resolved thread or issue:\n{{ webhook.trigger }}', maxTokens: 500, temperature: 0.2, credentialId: '' }),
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
    description: 'Shopify/WooCommerce cart-abandoned webhook (with the customer\'s "email") → AI writes a personalized cart-recovery email referencing the items left behind → human approval → send.',
    category: 'E-commerce',
    sampleInput: { email: 'ana@example.com', name: 'Ana', items: [{ title: 'Trail shoes', price: 89 }] },
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Cart abandoned webhook (Shopify)', method: 'POST', path: 'cart-abandoned' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Write personalized recovery email', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'Write a warm, personalized cart-recovery email referencing the specific items the customer left behind. Offer a small discount code. Be brief — 150 words max. Return only the email body.', userMessage: 'Abandoned cart:\n{{ webhook.trigger }}', maxTokens: 250, temperature: 0.5, credentialId: '' }),
        n('approval', 'human_approval', 500, 100, { label: 'Approve recovery email', message: 'Approve sending this cart-recovery email to the customer?', expiresInMinutes: 240 }),
        n('email', 'gmail_send', 750, 100, { label: 'Send recovery email', to: '{{ webhook.trigger.email }}', subject: 'Did you forget something? Your cart is waiting', body: '{{ ai.response }}', credentialId: '' }),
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
    sampleInput: { order_id: 'A-1001', total: 129, billing_country: 'US', shipping_country: 'US', email: 'ana@example.com' },
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'New order webhook (Shopify/Woo)', method: 'POST', path: 'new-order' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Fraud signal check', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'Analyze the order for fraud signals: billing/shipping address mismatch, unusual order velocity, high-value first order, suspicious email patterns. Return JSON: {risk: low|medium|high, reasons: [...]}. Reply with only the JSON.', userMessage: 'Order:\n{{ webhook.trigger }}', maxTokens: 150, temperature: 0.1, credentialId: '' }),
        n('cond', 'condition', 500, 100, { label: 'Low-risk order?', condition: `String(${aiJson('ai')}.risk).toLowerCase() === 'low'` }),
        n('auto-fulfill', 'set_variable', 750, 0, { label: 'Auto-fulfill (low risk)', variableName: 'fulfillmentStatus', value: 'auto-approved' }),
        n('review-approval', 'human_approval', 750, 200, { label: 'Route to manual review', message: 'High-risk order detected. Approve routing to manual review and pausing fulfillment?', expiresInMinutes: 240 }),
        n('alert', 'slack_message', 1000, 200, { label: 'Alert fraud team', channel: '#fraud-review', text: 'High-risk order held for review:\n{{ ai.response }}', credentialId: '' }),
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
    sampleInput: {},
    premium: true,
    definition: {
      nodes: [
        n('cron', 'manual_trigger', 0, 100, { label: 'Daily review digest' }),
        n('fetch', 'http_request', 250, 100, { label: 'Fetch new reviews', method: 'GET', url: '', headers: {}, body: '' }),
        n('ai', 'ai_agent', 500, 100, { label: 'Summarize sentiment + issues', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'Read the new product reviews from the last 24 hours. Summarize overall sentiment, surface the top 3 issues customers mentioned, and highlight any 1-star reviews that need a response. Be brief — 6 bullets max.', userMessage: 'New reviews:\n{{ fetch.data }}', maxTokens: 300, temperature: 0.2, credentialId: '' }),
        n('approval', 'human_approval', 750, 100, { label: 'Approve digest', message: 'Approve posting the daily review digest to Slack and emailing the store manager?', expiresInMinutes: 1440 }),
        n('slack', 'slack_message', 1000, 0, { label: 'Post to #reviews', channel: '#reviews', text: '{{ ai.response }}', credentialId: '' }),
        n('email', 'gmail_send', 1000, 200, { label: 'Email store manager', to: '', subject: 'Daily product review digest', body: '{{ ai.response }}', credentialId: '' }),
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
    sampleInput: {},
    premium: true,
    definition: {
      nodes: [
        n('cron', 'manual_trigger', 0, 100, { label: 'Daily inventory check' }),
        n('fetch', 'http_request', 250, 100, { label: 'Fetch inventory levels', method: 'GET', url: '', headers: {}, body: '' }),
        n('ai', 'ai_agent', 500, 100, { label: 'Predict 7-day stockout risk', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'Read current inventory levels + 30-day sales velocity. For each SKU, predict whether it will stock out within 7 days. Return JSON: {critical_skus: [{sku, days_until_out, current_stock}], warning_skus: [...]}. Reply with only the JSON.', userMessage: 'Inventory data:\n{{ fetch.data }}', maxTokens: 300, temperature: 0.1, credentialId: '' }),
        n('cond', 'condition', 750, 100, { label: 'Any critical SKUs?', condition: `(${aiJson('ai')}.critical_skus || []).length > 0` }),
        n('approval', 'human_approval', 1000, 0, { label: 'Approve buyer alert', message: 'Approve alerting the buyer about critical stockout risks?', expiresInMinutes: 60 }),
        n('slack', 'slack_message', 1250, 0, { label: 'Alert buyer', channel: '#procurement', text: 'Critical stockout risk:\n{{ ai.response }}', credentialId: '' }),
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
    sampleInput: { name: 'Ana', resume_text: '5 years of backend engineering with Go and Postgres', job_description: 'Senior backend engineer' },
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Application submitted webhook', method: 'POST', path: 'application' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Extract skills + rank', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'Read the resume and the job description. Extract the candidate\'s top skills, score fit on 0-100, and write a 2-sentence assessment. Return JSON: {score: number, skills: string[], assessment: string}. Reply with only the JSON.', userMessage: 'Application:\n{{ webhook.trigger }}', maxTokens: 250, temperature: 0.2, credentialId: '' }),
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
    description: 'Candidate reply webhook (with the candidate\'s "email") → AI detects availability + matches interviewer calendar → human approval → send calendar invite + confirmation email.',
    category: 'HR',
    sampleInput: { email: 'ana@example.com', message: 'I can do Tuesday or Thursday afternoon.' },
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Candidate availability reply', method: 'POST', path: 'interview-reply' }),
        n('fetch-cal', 'http_request', 250, 100, { label: 'Fetch interviewer calendar', method: 'GET', url: '', headers: {}, body: '' }),
        n('ai', 'ai_agent', 500, 100, { label: 'Find best slot', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'Read the candidate\'s availability and the interviewer\'s calendar. Pick the earliest overlapping 1-hour slot. Return JSON: {start: ISO string, end: ISO string}. Reply with only the JSON.', userMessage: 'Candidate reply:\n{{ webhook.trigger }}\n\nInterviewer calendar:\n{{ fetch-cal.data }}', maxTokens: 100, temperature: 0.1, credentialId: '' }),
        n('approval', 'human_approval', 750, 100, { label: 'Approve invite', message: 'Approve sending the calendar invite and confirmation email?', expiresInMinutes: 240 }),
        n('invite', 'custom_connector', 1000, 0, { label: 'Send calendar invite (Google Calendar)', connectorId: '', operation: '', credentialId: '', input: {} }),
        n('confirm', 'gmail_send', 1000, 200, { label: 'Send confirmation email', to: '{{ webhook.trigger.email }}', subject: 'Your interview is scheduled', body: 'Your interview slot: {{ ai.response }}', credentialId: '' }),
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
    sampleInput: { name: 'Ana', role: 'Backend engineer', team: 'Platform', seniority: 'senior' },
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'New hire webhook (HRIS)', method: 'POST', path: 'new-hire' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Generate role-specific checklist', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'Generate an onboarding checklist for the new hire based on their role, team, and seniority. Include: equipment, accounts to provision, intro meetings, training modules, and 30/60/90-day milestones. Return as a markdown list.', userMessage: 'New hire:\n{{ webhook.trigger }}', maxTokens: 500, temperature: 0.3, credentialId: '' }),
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
    sampleInput: { name: 'Ben', role: 'Support lead', team: 'Support', last_day: '2026-12-15' },
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Termination webhook (HRIS)', method: 'POST', path: 'termination' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Generate offboarding checklist', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'Generate an offboarding checklist for the departing employee. Include: accounts to revoke (email, Slack, GitHub, AWS, etc.), hardware to recover, knowledge transfer items, exit interview scheduling, and final paycheck processing. Return as a markdown list.', userMessage: 'Departing employee:\n{{ webhook.trigger }}', maxTokens: 400, temperature: 0.2, credentialId: '' }),
        n('approval', 'human_approval', 500, 100, { label: 'Approve offboarding tasks', message: 'Approve creating offboarding tasks in Jira/Asana and notifying IT?', expiresInMinutes: 1440 }),
        n('tasks', 'custom_connector', 750, 0, { label: 'Create offboarding tasks (Jira/Asana)', connectorId: '', operation: '', credentialId: '', input: {} }),
        n('it-alert', 'slack_message', 750, 200, { label: 'Notify IT team', channel: '#it-ops', text: 'Offboarding started:\n{{ ai.response }}', credentialId: '' }),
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
