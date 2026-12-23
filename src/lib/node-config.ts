import { NodeTypeConfig, NodeCategory } from './types'

/**
 * The palette intentionally exposes only node types with a registered executor.
 * Deprecated generic node types remain available as hidden configurations so
 * previously saved workflows can still be rendered and edited.
 */
export const NODE_CATEGORIES: NodeCategory[] = [
  {
    label: 'Triggers',
    icon: 'Zap',
    nodeTypes: [
      {
        type: 'webhook_trigger', editor: 'trigger', label: 'Webhook Trigger', description: 'Start a workflow from a verified webhook', icon: 'Webhook', color: '#10b981',
        defaultData: { label: 'Webhook Trigger', method: 'POST', path: '', responseMode: 'immediately', responseTimeoutSeconds: 20 }, inputs: [], outputs: ['trigger'],
      },
      {
        type: 'manual_trigger', editor: 'trigger', label: 'Manual Trigger', description: 'Start a workflow manually or through the API', icon: 'Play', color: '#10b981',
        defaultData: { label: 'Manual Trigger' }, inputs: [], outputs: ['trigger'],
      },
      {
        type: 'schedule_trigger', editor: 'trigger', label: 'Schedule Trigger', description: 'Start a workflow on a cron schedule', icon: 'Clock', color: '#10b981',
        defaultData: { label: 'Schedule Trigger', cron: '0 9 * * *', timezone: 'UTC', enabled: true }, inputs: [], outputs: ['trigger'],
      },
      {
        type: 'event_trigger', editor: 'trigger', label: 'Event Trigger', description: 'Start a workflow when an app event happens (polling)', icon: 'Radio', color: '#10b981',
        defaultData: { label: 'Event Trigger', integration: 'gmail', event: 'new_email', credentialId: '', config: { query: 'is:unread' }, pollIntervalSeconds: 300, enabled: true }, inputs: [], outputs: ['trigger'],
      },
      {
        type: 'conversation_trigger', editor: 'trigger', label: 'Conversation Trigger', description: 'Start a workflow from a customer message on WhatsApp, Messenger, Telegram, or Instagram. Arrives through a webhook for that channel; the step records the chat, answers simple messages instantly and hands your workflow the message and history.', icon: 'MessageSquare', color: '#10b981',
        defaultData: { label: 'Conversation Trigger', channel: 'whatsapp', fastPathEnabled: true }, inputs: [], outputs: ['message', 'customerId', 'channel', 'conversationId', 'history', 'repliedInstantly', 'fastPathReply', 'replySent'],
      },
      {
        type: 'form_trigger', editor: 'trigger', label: 'Form Submission Trigger', description: 'Start a workflow when someone submits a public form', icon: 'ClipboardList', color: '#10b981',
        defaultData: { label: 'Form Submission Trigger', path: '', form: { enabled: true, title: 'Form submission', description: '', successMessage: '', fields: [{ name: 'name', label: 'Name', type: 'text', required: true }] } }, inputs: [], outputs: ['trigger', 'submissionId', 'submittedAt', 'fields', 'files'],
      },
      {
        type: 'email_trigger', editor: 'trigger', label: 'Inbound Email Trigger', description: 'Start a workflow when an email arrives at this workflow address', icon: 'Mail', color: '#10b981',
        defaultData: { label: 'Inbound Email Trigger' }, inputs: [], outputs: ['trigger', 'from', 'fromName', 'to', 'subject', 'text', 'html', 'attachments', 'messageId', 'receivedAt'],
      },
      {
        type: 'error_trigger', editor: 'trigger', label: 'Workflow Error Trigger', description: 'Start a workflow when another workflow in your organization fails', icon: 'AlertTriangle', color: '#10b981',
        defaultData: { label: 'Workflow Error Trigger', enabled: true }, inputs: [], outputs: ['trigger', 'failedWorkflowId', 'failedWorkflowName', 'executionId', 'failedNodeId', 'error', 'timestamp'],
      },
      {
        type: 'whatsapp_trigger', editor: 'trigger', label: 'WhatsApp Trigger', description: 'Start a workflow when a WhatsApp message arrives', icon: 'MessageCircle', color: '#10b981',
        defaultData: { label: 'WhatsApp Trigger' }, inputs: [], outputs: ['trigger', 'senderPhone', 'senderName', 'messageType', 'text', 'mediaId', 'buttonId', 'raw'],
      },
      {
        type: 'payment_trigger', editor: 'trigger', label: 'Payment & Billing Trigger', description: 'Start a workflow from a verified Stripe, Paystack, or Flutterwave payment event. Check outcome (succeeded, failed, pending, refunded, unknown) before treating it as money received', icon: 'CreditCard', color: '#10b981',
        defaultData: { label: 'Payment & Billing Trigger', provider: 'stripe' }, inputs: [], outputs: ['trigger', 'provider', 'eventType', 'eventId', 'amount', 'amountUnit', 'currency', 'customerEmail', 'reference', 'status', 'outcome', 'metadata'],
      },
      {
        type: 'rss_trigger', editor: 'trigger', label: 'RSS Feed Trigger', description: 'Start a workflow when a new item appears in an RSS or Atom feed', icon: 'Rss', color: '#10b981',
        defaultData: { label: 'RSS Feed Trigger', feedUrl: '', pollIntervalSeconds: 900, enabled: true }, inputs: [], outputs: ['trigger', 'title', 'link', 'pubDate', 'author', 'summary', 'guid'],
      },
      {
        type: 'subworkflow_trigger', editor: 'trigger', label: 'Sub-Workflow Trigger', description: 'Entry point for a workflow called by Execute Sub-Workflow or an AI Agent tool call', icon: 'Workflow', color: '#10b981',
        defaultData: { label: 'Sub-Workflow Trigger' }, inputs: [], outputs: ['trigger', 'parentExecutionId', 'inputs'],
      },
      {
        type: 'jarvis_trigger', editor: 'trigger', label: 'LayPilot Trigger', description: 'Start a workflow from an authenticated LayPilot voice or chat command across enabled channels', icon: 'Sparkles', color: '#10b981',
        defaultData: { label: 'LayPilot Trigger', intentDescription: '', triggerKeywords: [], channels: ['web', 'whatsapp'], requireApprovalForExternal: true, phoneNumberId: '', authorizedSenders: [] }, inputs: [], outputs: ['trigger', 'command', 'intent', 'entities', 'channel', 'senderId', 'jarvisTriggered'],
      },
      {
        type: 'trigger', editor: 'trigger', label: 'Legacy Trigger', description: 'Legacy saved workflow trigger', icon: 'Play', color: '#10b981', hidden: true,
        defaultData: { label: 'Trigger' }, inputs: [], outputs: ['trigger'],
      },
      { type: 'action', editor: 'action', label: 'Legacy Action', description: 'Legacy saved workflow action', icon: 'ArrowRight', color: '#3b82f6', hidden: true, defaultData: { label: 'Action' }, inputs: [], outputs: ['result'] },
    ],
  },
  {
    label: 'Actions', icon: 'ArrowRight', nodeTypes: [
      {
        type: 'http_request', editor: 'action', label: 'HTTP Request', description: 'Call a public HTTP API', icon: 'Globe', color: '#3b82f6',
        defaultData: { label: 'HTTP Request', method: 'GET', url: '', headers: {}, body: '' }, inputs: ['url', 'method', 'headers', 'body'], outputs: ['status', 'data', 'headers'],
      },
      {
        type: 'gmail_send', editor: 'action', label: 'Send Email (Gmail)', description: 'Send email using a connected Gmail credential', icon: 'Mail', color: '#3b82f6',
        defaultData: { label: 'Send Email', to: '', subject: '', body: '', credentialId: '' }, inputs: ['to', 'subject', 'body'], outputs: ['messageId'],
      },
      {
        type: 'slack_message', editor: 'action', label: 'Slack Message', description: 'Send a message using a connected Slack credential', icon: 'MessageSquare', color: '#3b82f6',
        defaultData: { label: 'Slack Message', channel: '', text: '', credentialId: '' }, inputs: ['channel', 'text'], outputs: ['messageTs', 'channelId'],
      },
      {
        type: 'whatsapp_message', editor: 'action', label: 'WhatsApp Message', description: 'Send a WhatsApp message using a connected Twilio credential (WhatsApp Business via Twilio)', icon: 'MessageSquare', color: '#25D366',
        defaultData: { label: 'WhatsApp Message', to: '', from: '', body: '', credentialId: '' }, inputs: ['to', 'from', 'body'], outputs: ['messageSid', 'status'],
      },
      {
        type: 'integration_action', editor: 'integration', label: 'App Action', description: 'Call any connected app (Shopify, Linear, Jira, Dropbox, QuickBooks, ...). Pick the app and operation, then connect a credential.', icon: 'Puzzle', color: '#6366f1',
        defaultData: { label: 'App Action', integration: '', operation: '', credentialId: '', input: {}, safePacing: false, dailyCap: 25 }, inputs: [], outputs: ['data'],
      },
      {
        type: 'spreadsheet', editor: 'advanced', label: 'Spreadsheet (Google Sheets)', description: 'Read rows from, or append rows to, a Google Sheet. Appending writes data: put a Human Approval step before it when the rows matter', icon: 'Table2', color: '#16a34a',
        defaultData: { label: 'Spreadsheet', operation: 'read_rows', credentialId: '', spreadsheet: '', range: '', headerRow: true, maxRows: 1000 }, inputs: ['spreadsheet', 'range', 'values'], outputs: ['records', 'rows', 'headers', 'count'],
      },
      {
        type: 'github', editor: 'advanced', label: 'GitHub (pull requests)', description: 'Read the files a pull request changes, or post a comment on it. Commenting writes to GitHub: put a Human Approval step before it', icon: 'GitPullRequest', color: '#24292f',
        defaultData: { label: 'GitHub', operation: 'read_pr_files', credentialId: '', repository: '', pullNumber: '', maxFiles: 100 }, inputs: ['repository', 'pullNumber', 'body'], outputs: ['diff', 'files', 'filenames', 'count'],
      },
      {
        type: 'calendar_event', editor: 'advanced', label: 'Calendar Event (Google Calendar)', description: 'Create a Google Calendar event and optionally invite people. Invites go out by email: put a Human Approval step before it', icon: 'CalendarPlus', color: '#2563eb',
        defaultData: { label: 'Calendar Event', credentialId: '', title: '', start: '', end: '', attendees: '', description: '', location: '', addMeet: false, sendInvites: true }, inputs: ['title', 'start', 'end', 'attendees'], outputs: ['eventId', 'url', 'meetLink'],
      },
      {
        type: 'zendesk_ticket', editor: 'advanced', label: 'Zendesk Ticket', description: 'Read a Zendesk ticket, add a reply or internal note, or change its status, priority and tags. A public reply emails the customer: put a Human Approval step before any write', icon: 'LifeBuoy', color: '#03363d',
        defaultData: { label: 'Zendesk Ticket', operation: 'read_ticket', credentialId: '', subdomain: '', ticketId: '', body: '', status: '', priority: '', tags: '' }, inputs: ['ticketId', 'body'], outputs: ['subject', 'description', 'status', 'url'],
      },
      {
        type: 'freshdesk_ticket', editor: 'advanced', label: 'Freshdesk Ticket', description: 'Read a Freshdesk ticket, add a reply or private note, or change its status, priority and tags. A public reply emails the customer: put a Human Approval step before any write', icon: 'LifeBuoy', color: '#25c16f',
        defaultData: { label: 'Freshdesk Ticket', operation: 'read_ticket', credentialId: '', domain: '', ticketId: '', body: '', status: '', priority: '', tags: '' }, inputs: ['ticketId', 'body'], outputs: ['subject', 'description', 'status', 'url'],
      },
      {
        type: 'helpscout_conversation', editor: 'advanced', label: 'Help Scout Conversation', description: 'Read a Help Scout conversation, add a reply or private note, or change its status and tags. A public reply emails the customer: put a Human Approval step before any write', icon: 'LifeBuoy', color: '#1292ee',
        defaultData: { label: 'Help Scout Conversation', operation: 'read_conversation', credentialId: '', conversationId: '', body: '', status: '', tags: '' }, inputs: ['conversationId', 'body'], outputs: ['subject', 'description', 'status', 'url'],
      },
      {
        type: 'custom_connector', editor: 'advanced', label: 'Custom Connector', description: 'Call an organization-owned REST connector', icon: 'Puzzle', color: '#6366f1',
        defaultData: { label: 'Custom Connector', connectorId: '', operation: '', credentialId: '', input: {} }, inputs: ['connectorId', 'operation', 'input'], outputs: ['data', 'status'],
      },
      {
        type: 'mcp_tool', editor: 'advanced', label: 'MCP Tool', description: 'Call an enabled tool on a registered MCP server. Tools that can change data need a Human Approval step directly before this node', icon: 'Plug', color: '#10b981',
        defaultData: { label: 'MCP Tool', serverId: '', operation: '', arguments: {} }, inputs: ['serverId', 'operation', 'arguments'], outputs: ['text', 'truncated'],
      },
    ],
  },
  {
    label: 'AI & LLM', icon: 'Brain', nodeTypes: [
      {
        type: 'ai_agent', editor: 'ai', label: 'AI Completion', description: 'Generate a response with a configured model', icon: 'Sparkles', color: '#8b5cf6',
        defaultData: { label: 'AI Completion', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a helpful assistant.', userMessage: '', maxTokens: 2048, temperature: 0.2, credentialId: '' },
        inputs: ['userMessage', 'context'], outputs: ['response', 'usage'],
      },
      {
        type: 'openai_completion', editor: 'ai', label: 'OpenAI Completion', description: 'Call OpenAI using the platform or workflow credential', icon: 'Brain', color: '#8b5cf6',
        defaultData: { label: 'OpenAI Completion', model: 'gpt-4o-mini', prompt: '', maxTokens: 2048, temperature: 0.2 }, inputs: ['prompt'], outputs: ['text', 'usage'],
      },
      {
        type: 'format_social', editor: 'ai', label: 'Format for Social', description: 'Generate validated X, LinkedIn, and Instagram variants from one master draft', icon: 'Sparkles', color: '#8b5cf6',
        defaultData: { label: 'Format for Social', input: '', platforms: ['x', 'linkedin', 'instagram'], model: 'gpt-4o-mini', maxTokens: 2048, temperature: 0.2, credentialId: '', mediaAspectRatio: '' },
        inputs: ['input', 'platforms', 'mediaAspectRatio'], outputs: ['x_post', 'linkedin_post', 'instagram_caption', 'aspect_ratio_warning', 'warnings'],
      },
      {
        type: 'rag_query', editor: 'ai', label: 'Knowledge Base Query', description: 'Retrieve relevant project knowledge and answer with source context', icon: 'Search', color: '#8b5cf6',
        defaultData: { label: 'Knowledge Base Query', query: '', topK: 5, minScore: 0.5, model: 'gpt-4o-mini' }, inputs: ['query'], outputs: ['answer', 'sources', 'usage'],
      },
    ],
  },
  {
    label: 'Logic & Flow', icon: 'GitBranch', nodeTypes: [
      {
        type: 'condition', editor: 'condition', label: 'If / Else', description: 'Branch using a safe expression', icon: 'GitBranch', color: '#f59e0b',
        defaultData: { label: 'If / Else', condition: 'true' }, inputs: ['condition'], outputs: ['true', 'false'],
      },
      {
        type: 'router', editor: 'advanced', label: 'Router', description: 'Route execution using a safe expression', icon: 'GitBranch', color: '#f59e0b',
        defaultData: { label: 'Router', expression: "'primary'", defaultRoute: 'primary', routes: 'primary,secondary' }, inputs: ['expression'], outputs: ['primary', 'secondary'],
      },
      {
        type: 'merge', editor: 'merge', label: 'Merge', description: 'Wait for every branch that ran, then combine their results into one', icon: 'Merge', color: '#f59e0b',
        defaultData: { label: 'Merge', mode: 'append' }, inputs: ['branch1', 'branch2'], outputs: ['merged'],
      },
      {
        type: 'iterator', editor: 'advanced', label: 'Iterator', description: 'Normalize an array for downstream processing', icon: 'Repeat', color: '#f59e0b',
        defaultData: { label: 'Iterator', items: '[]' }, inputs: ['items'], outputs: ['items', 'count'],
      },
      {
        type: 'aggregator', editor: 'advanced', label: 'Aggregator', description: 'Group and aggregate items', icon: 'Merge', color: '#f59e0b',
        defaultData: { label: 'Aggregator', source: '', groupBy: '' }, inputs: ['source', 'groupBy'], outputs: ['items', 'groups'],
      },
      {
        type: 'human_approval', editor: 'advanced', label: 'Human Approval', description: 'Pause execution until an authorized reviewer approves or rejects', icon: 'Hourglass', color: '#ef4444',
        defaultData: { label: 'Human Approval', message: 'Please review this action.', expiresInMinutes: 1440 }, inputs: ['message'], outputs: ['status', 'response'],
      },
      {
        type: 'manual_handoff', editor: 'advanced', label: 'Manual Hand-off', description: 'Pause for an unsupported social action; complete it in the platform and mark it posted', icon: 'Smartphone', color: '#ef4444',
        defaultData: { label: 'Manual Hand-off', platform: 'instagram', action: 'Finish this action manually', recipient: '', instructions: '', accountHandle: '', caption: '', mediaUrl: '', expiresInMinutes: 1440 },
        inputs: ['recipient', 'instructions', 'caption', 'mediaUrl'], outputs: ['status', 'response'],
      },
      {
        type: 'convert', editor: 'advanced', label: 'Data Tools', description: 'Fingerprint text, read and write XML, and add, compare or format dates in any time zone', icon: 'Wrench', color: '#0ea5e9',
        defaultData: { label: 'Data Tools', operation: 'date_format', value: '', pattern: "yyyy-MM-dd HH:mm", timeZone: 'UTC', amount: '1', unit: 'days', to: '', period: 'day', algorithm: 'sha256', encoding: 'hex', rootName: 'root', declaration: false }, inputs: ['value', 'to'], outputs: ['formatted', 'iso', 'value', 'hash', 'xml'],
      },
      {
        type: 'file', editor: 'advanced', label: 'File', description: 'Create, download, read and convert files: CSV to rows, rows to CSV, JSON, base64. Files are kept for 7 days.', icon: 'FileText', color: '#0ea5e9',
        defaultData: { label: 'File', operation: 'parse_csv', file: '', content: '', name: '', mimeType: '', url: '', rows: '', delimiter: 'comma', hasHeader: true, protectFormulas: true, keepDays: 7 }, inputs: ['file', 'content', 'url', 'rows'], outputs: ['file', 'rows', 'text', 'value', 'base64'],
      },
      {
        type: 'respond_to_webhook', editor: 'advanced', label: 'Respond to Webhook', description: 'Send a status, headers and body back to the caller of this workflow\'s webhook. Set the webhook trigger to wait for it.', icon: 'Reply', color: '#10b981',
        defaultData: { label: 'Respond to Webhook', statusCode: 200, contentType: 'json', body: '{"ok":true}', headers: {} }, inputs: ['body'], outputs: ['responded', 'statusCode'],
      },
      {
        type: 'data_store', editor: 'advanced', label: 'Data Store', description: 'Read or write a persistent key/value store: cursors, dedup lists, counters, lookup tables. Set and increment change data: put a Human Approval step before them when the write matters', icon: 'Database', color: '#0ea5e9',
        defaultData: { label: 'Data Store', operation: 'get_by_key', storeName: '', key: '', value: null, amount: 1, prefix: '', limit: 100 }, inputs: ['key', 'value'], outputs: ['value', 'records', 'count'],
      },
      { type: 'glass_node', editor: 'advanced', label: 'Glass Node', description: 'A glassmorphic dark-mode showcase card for the Specification Approval Pipeline template. Not a runtime node — use it for visual demos only.', icon: 'Sparkles', color: '#a855f7', hidden: true, defaultData: { label: 'Glass Node', glassCategory: 'Action', glassSubtitle: '', glassIcon: 'Zap', glassVariant: 'gradient', glassStatus: 'pending' }, inputs: [], outputs: ['output'] },
      { type: 'loop', editor: 'loop', label: 'Legacy Loop', description: 'Legacy workflow node', icon: 'Repeat', color: '#f59e0b', hidden: true, defaultData: { label: 'Loop' }, inputs: [], outputs: [] },
      { type: 'wait', editor: 'wait', label: 'Legacy Wait', description: 'Legacy workflow node', icon: 'Timer', color: '#f59e0b', hidden: true, defaultData: { label: 'Wait' }, inputs: [], outputs: [] },
      { type: 'sub_workflow', editor: 'advanced', label: 'Sub-workflow', description: 'Run another active workflow in the same project', icon: 'Puzzle', color: '#6366f1', defaultData: { label: 'Sub-workflow', workflowId: '' }, inputs: ['workflowId'], outputs: ['childOutput'] },
    ],
  },
  {
    label: 'Data & Utilities', icon: 'Database', nodeTypes: [
      { type: 'data_compare', editor: 'advanced', label: 'Compare Datasets', description: 'Compare two arrays and separate unmatched and matching records', icon: 'GitCompare', color: '#0ea5e9', defaultData: { label: 'Compare Datasets', left: '', right: '', keyField: 'id' }, inputs: ['left', 'right'], outputs: ['onlyA', 'same', 'onlyB', 'countA', 'countB', 'matchedCount'] },
      { type: 'noop', editor: 'advanced', label: 'No Operation', description: 'Pass the previous step output through unchanged', icon: 'ArrowRight', color: '#64748b', defaultData: { label: 'No Operation' }, inputs: [], outputs: ['result', 'passedThrough'] },
      { type: 'debug', editor: 'advanced', label: 'Debug Snapshot', description: 'Capture a bounded, secret-redacted snapshot of workflow context for run inspection', icon: 'Search', color: '#64748b', defaultData: { label: 'Debug Snapshot', includeContext: true, maxDepth: 4 }, inputs: [], outputs: ['snapshot', 'keys', 'capturedAt'] },
    ],
  },
  {
    label: 'Transform', icon: 'Wand2', nodeTypes: [
      {
        type: 'set_variable', editor: 'transform', label: 'Set Variable', description: 'Set or update a workflow context variable', icon: 'Variable', color: '#ec4899',
        defaultData: { label: 'Set Variable', variableName: 'result', value: '' }, inputs: ['variableName', 'value'], outputs: ['value', 'context'],
      },
      {
        type: 'transform', editor: 'transform', label: 'Legacy Transform', description: 'Legacy saved workflow transform', icon: 'Wand2', color: '#ec4899', hidden: true,
        defaultData: { label: 'Transform', variableName: 'result', value: '' }, inputs: ['variableName', 'value'], outputs: ['value'],
      },
      {
        type: 'formula', editor: 'advanced', label: 'Formula', description: 'Evaluate a safe expression against workflow data', icon: 'Braces', color: '#ec4899',
        defaultData: { label: 'Formula', expression: 'true' }, inputs: ['expression'], outputs: ['result'],
      },
      {
        type: 'mapper', editor: 'advanced', label: 'Field Mapper', description: 'Map and rename structured fields', icon: 'Wand2', color: '#ec4899',
        defaultData: { label: 'Field Mapper', mapping: '{}' }, inputs: ['input', 'mapping'], outputs: ['result'],
      },
      {
        type: 'code', editor: 'code', label: 'Safe Expression', description: 'Transform data with the restricted expression evaluator', icon: 'Code', color: '#ec4899',
        defaultData: { label: 'Safe Expression', language: 'javascript', code: 'triggerData' }, inputs: ['input', 'code'], outputs: ['result'],
      },
      {
        type: 'javascript', editor: 'code', label: 'JavaScript (Sandbox)', description: 'Run real JavaScript in an isolated WASM VM — no network, filesystem or host access', icon: 'Braces', color: '#ec4899',
        defaultData: { label: 'JavaScript', code: 'return input' }, inputs: ['input', 'code'], outputs: ['result'],
      },
      {
        type: 'python', editor: 'code', label: 'Python (Sandbox)', description: 'Run real Python in a hardened subprocess — no network, subprocesses or file writes, capped memory and time', icon: 'Terminal', color: '#f59e0b',
        defaultData: { label: 'Python', code: 'result = input' }, inputs: ['input', 'code'], outputs: ['result'],
      },
      {
        type: 'delay', editor: 'delay', label: 'Delay', description: 'Delay execution by a bounded number of seconds', icon: 'Hourglass', color: '#ec4899',
        defaultData: { label: 'Delay', seconds: 5 }, inputs: ['seconds'], outputs: ['delayedOutput'],
      },
    ],
  },
]

/**
 * Sub-nodes plug into a step instead of being dropped into its flow, so they are not in the node library
 * (NODE_CATEGORIES). They are added with the "+" under a step's port. See src/lib/sub-nodes.ts.
 */
const SUB_NODE_TYPE_CONFIGS: NodeTypeConfig[] = [
  {
    type: 'chat_model', editor: 'ai', label: 'Chat Model', description: 'The model an AI step uses. Plug it into the Chat Model port under the step.', icon: 'Brain', color: '#8b5cf6',
    defaultData: { label: 'Chat Model', provider: 'openai', model: 'gpt-4o-mini', credentialId: '', temperature: 0.2, maxTokens: 2048 }, inputs: [], outputs: [],
  },
  {
    type: 'memory', editor: 'memory', label: 'Memory', description: 'Notes your organization has approved, recalled for an AI step. Read-only. Plug it into the Memory port under the step.', icon: 'Database', color: '#0ea5e9',
    defaultData: { label: 'Memory', scopes: 'both', limit: 5 }, inputs: [], outputs: [],
  },
  {
    type: 'tool', editor: 'tool', label: 'Tool', description: 'Lets an AI step read from one of your connected apps. It can only ask for changes, which a second person must approve. Plug it into the Tools port under the step.', icon: 'Wrench', color: '#f59e0b',
    defaultData: { label: 'Tool', credentialId: '', proposals: false }, inputs: [], outputs: [],
  },
]

export function getNodeTypeConfig(type: string): NodeTypeConfig | undefined {
  for (const category of NODE_CATEGORIES) {
    const found = category.nodeTypes.find(node => node.type === type)
    if (found) return found
  }
  return SUB_NODE_TYPE_CONFIGS.find(node => node.type === type)
}


/**
 * Runtime support is part of the node-definition contract, not implied by a
 * palette entry. `executor` nodes dispatch directly, `adapter` nodes are
 * normalized by execution-engine before dispatch, `orchestrated` nodes are
 * handled by the execution engine itself, and `unsupported` nodes are retained
 * only so old workflows can be inspected/migrated safely.
 */
export type NodeRuntimeSupport = 'executor' | 'adapter' | 'orchestrated' | 'unsupported'

const NODE_RUNTIME_SUPPORT: Record<string, NodeRuntimeSupport> = {
  webhook_trigger: 'executor',
  manual_trigger: 'executor',
  schedule_trigger: 'executor',
  event_trigger: 'executor',
  conversation_trigger: 'executor',
  jarvis_trigger: 'executor',
  form_trigger: 'executor',
  email_trigger: 'executor',
  error_trigger: 'executor',
  whatsapp_trigger: 'executor',
  payment_trigger: 'executor',
  rss_trigger: 'executor',
  subworkflow_trigger: 'executor',
  trigger: 'adapter',
  action: 'adapter',
  http_request: 'executor',
  gmail_send: 'executor',
  slack_message: 'executor',
  whatsapp_message: 'executor',
  integration_action: 'executor',
  format_social: 'executor',
  spreadsheet: 'executor',
  github: 'executor',
  calendar_event: 'executor',
  zendesk_ticket: 'executor',
  freshdesk_ticket: 'executor',
  helpscout_conversation: 'executor',
  custom_connector: 'executor',
  mcp_tool: 'executor',
  ai_agent: 'executor',
  // A sub-node is never run on its own: it is folded into the step it plugs into (src/lib/sub-nodes.ts).
  chat_model: 'orchestrated',
  memory: 'orchestrated',
  tool: 'orchestrated',
  openai_completion: 'executor',
  rag_query: 'executor',
  condition: 'executor',
  router: 'executor',
  merge: 'executor',
  iterator: 'executor',
  aggregator: 'executor',
  human_approval: 'orchestrated',
  manual_handoff: 'orchestrated',
  loop: 'unsupported',
  wait: 'adapter',
  sub_workflow: 'orchestrated',
  set_variable: 'executor',
  transform: 'adapter',
  formula: 'executor',
  mapper: 'executor',
  code: 'executor',
  javascript: 'executor',
  python: 'executor',
  delay: 'executor',
  data_store: 'executor',
  file: 'executor',
  convert: 'executor',
  data_compare: 'executor',
  noop: 'executor',
  debug: 'executor',
  respond_to_webhook: 'executor',
  glass_node: 'unsupported',
}

export function getNodeRuntimeSupport(type: string): NodeRuntimeSupport | undefined {
  return NODE_RUNTIME_SUPPORT[type]
}
