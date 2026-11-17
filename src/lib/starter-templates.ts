/**
 * The free starter templates. Safe in the browser bundle: these are free
 * for every plan. Premium templates live in premium-templates.ts, which only
 * the server loads.
 */

import { n, e, labelIn, aiLabel, aiSays, plug, chatModel, memoryNode, toolNode, type WorkflowTemplate } from '@/lib/template-helpers'

export const STARTER_TEMPLATES: WorkflowTemplate[] = [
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
    name: 'Email digest → Slack',
    description: 'Run manually with the emails to summarize (an "emails" field), get a 3-bullet digest, and send it to Slack (with approval). It does not read your inbox.',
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
    name: 'List → count and first item',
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
    description: 'Webhook on new PR, summarize the pull request details the webhook sends (title, description, branch) with AI, store the summary for review. GitHub\'s own PR webhook does not include the code changes, so send a "diff" field if you want them summarized.',
    category: 'DevOps',
    sampleInput: { title: 'Add retry to uploads', diff: '+ retry(upload, 3)' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'PR webhook', method: 'POST', path: 'pr' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Summarize pull request', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'Summarize this GitHub pull request in 3 bullets, using only the details given (title, description, branch, and a diff if one is included). Do not guess at code changes that are not included.', userMessage: 'Pull request:\n{{ webhook.trigger }}', maxTokens: 200, temperature: 0.2, credentialId: '' }),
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
    name: 'Slack command → AI answer',
    description: 'Webhook fires on a Slack slash command, AI generates a response, store it. It does not post the answer back to Slack.',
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
    name: 'Group a list by category',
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
  {
    id: 'ai-support-reply-with-memory',
    name: 'Support reply that uses your saved notes',
    description: 'A customer question comes in, the AI recalls your approved policy and tone notes (Memory), drafts a reply, and a person approves it before Slack. Shows the Chat Model and Memory plug-ins.',
    category: 'AI',
    sampleInput: { customer: 'Ana', question: 'Can I get a refund after 20 days?' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Customer question', method: 'POST', path: 'support-question' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Draft reply', systemPrompt: 'You draft short, friendly support replies. Follow the saved notes about policy and tone when any are provided. If the notes do not cover the question, say a teammate will follow up. Never invent a policy.', userMessage: 'Customer: {{ webhook.trigger.customer }}\nQuestion: {{ webhook.trigger.question }}' }),
        chatModel('model', 220, 300, 'Chat Model', 'openai', 'gpt-4o-mini', { temperature: 0.3, maxTokens: 400 }),
        memoryNode('memory', 360, 300, 'Policy and tone notes', 'both', 5),
        n('approval', 'human_approval', 500, 100, { label: 'Approve reply', message: 'Approve posting this drafted reply to Slack?', expiresInMinutes: 240 }),
        n('slack', 'slack_message', 750, 100, { label: 'Post draft to Slack', channel: '#support', text: 'Draft reply for {{ webhook.trigger.customer }}:\n{{ ai.response }}', credentialId: '' }),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'approval'),
        e('e3', 'approval', 'slack'),
        plug('p1', 'model', 'ai', 'model'),
        plug('p2', 'memory', 'ai', 'memory'),
      ],
      variables: [],
    },
  },
  {
    id: 'github-pr-reviewer-with-tool',
    name: 'PR reviewer that reads GitHub itself',
    description: 'A pull request arrives, the AI reads the repo through a GitHub Tool, writes a review, and may ask to open an issue, which a second person must approve. Shows the Chat Model and Tool plug-ins.',
    category: 'DevOps',
    sampleInput: { repo: 'acme/web', number: 42, title: 'Add retry to uploads' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'PR webhook', method: 'POST', path: 'pr-review' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Review pull request', systemPrompt: 'You review pull requests. Use the GitHub tool to read the pull request and the files it touches. Report risks, missing tests and anything unclear in at most five bullets. Only state what you read; if you could not read something, say so. You may ask to open an issue for a real problem; a person will approve it first.', userMessage: 'Repository: {{ webhook.trigger.repo }}\nPull request number: {{ webhook.trigger.number }}\nTitle: {{ webhook.trigger.title }}' }),
        chatModel('model', 200, 300, 'Chat Model', 'anthropic', 'claude-sonnet-5-5', { temperature: 0.2, maxTokens: 800 }),
        toolNode('github-tool', 340, 300, 'GitHub', 'github', true),
        n('approval', 'human_approval', 500, 100, { label: 'Approve review post', message: 'Approve posting this review to Slack?', expiresInMinutes: 240 }),
        n('slack', 'slack_message', 750, 100, { label: 'Post review to Slack', channel: '#code-review', text: 'Review of {{ webhook.trigger.repo }}#{{ webhook.trigger.number }}:\n{{ ai.response }}', credentialId: '' }),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'approval'),
        e('e3', 'approval', 'slack'),
        plug('p1', 'model', 'ai', 'model'),
        plug('p2', 'github-tool', 'ai', 'tools'),
      ],
      variables: [],
    },
  },
  {
    id: 'ops-research-assistant-all-plugins',
    name: 'Ops research assistant (model, memory and tools)',
    description: 'Ask a question about your business. The AI recalls saved notes, looks in your Google Sheet and Notion for facts, and answers with what it found. A person approves before it posts to Slack. Uses all three plug-ins.',
    category: 'AI',
    sampleInput: { question: 'Which customers had overdue invoices last month?' },
    definition: {
      nodes: [
        n('manual', 'manual_trigger', 0, 100, { label: 'Ask a question' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Research the answer', systemPrompt: 'You answer operations questions for a small business. Use the saved notes for background and the tools to look up facts. Quote what you found and name where it came from. If the tools return nothing relevant, say you could not find it. Do not guess figures.', userMessage: 'Question: {{ manual.trigger.question }}' }),
        chatModel('model', 160, 300, 'Chat Model', 'anthropic', 'claude-sonnet-5-5', { temperature: 0.2, maxTokens: 900 }),
        memoryNode('memory', 300, 300, 'Business notes', 'both', 5),
        toolNode('sheets-tool', 440, 300, 'Google Sheets', 'google_sheets'),
        toolNode('notion-tool', 580, 300, 'Notion', 'notion'),
        n('approval', 'human_approval', 500, 100, { label: 'Approve answer', message: 'Approve posting this answer to Slack?', expiresInMinutes: 240 }),
        n('slack', 'slack_message', 750, 100, { label: 'Post answer to Slack', channel: '#ops', text: 'Q: {{ manual.trigger.question }}\n{{ ai.response }}', credentialId: '' }),
      ],
      edges: [
        e('e1', 'manual', 'ai'),
        e('e2', 'ai', 'approval'),
        e('e3', 'approval', 'slack'),
        plug('p1', 'model', 'ai', 'model'),
        plug('p2', 'memory', 'ai', 'memory'),
        plug('p3', 'sheets-tool', 'ai', 'tools'),
        plug('p4', 'notion-tool', 'ai', 'tools'),
      ],
      variables: [],
    },
  },
]
