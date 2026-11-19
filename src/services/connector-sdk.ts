import type { IntegrationCategory } from '@/lib/types'
import { listOperations as listRuntimeOperations } from './connectors/registry'

interface InputField {
  name: string
  type: 'string' | 'number' | 'boolean' | 'object' | 'array' | 'select'
  label: string
  required?: boolean
  options?: string[]
  placeholder?: string
  description?: string
}

interface OperationDef {
  key: string
  name: string
  description: string
  inputs: InputField[]
  outputs: Record<string, string>
  /** True only when a runtime connector or explicit inline adapter can execute this operation. */
  runtimeAvailable?: boolean
}

interface TriggerDef {
  key: string
  name: string
  description: string
  outputs: Record<string, string>
}

export interface IntegrationManifest {
  key: string
  name: string
  description: string
  category: IntegrationCategory
  logoUrl: string
  isPremium: boolean
  authTypes: string[]
  operations: OperationDef[]
  triggers: TriggerDef[]
  inputFields: InputField[]
}

const manifests = new Map<string, IntegrationManifest>()

const BUILTIN_MANIFESTS: IntegrationManifest[] = [
  {
    key: 'slack',
    name: 'Slack',
    description: 'Send messages, manage channels, and interact with Slack workspaces',
    category: 'messaging',
    logoUrl: '/integrations/slack.svg',
    isPremium: false,
    authTypes: ['oauth2'],
    operations: [
      { key: 'send_message', name: 'Send Message', description: 'Send a message to a channel', inputs: [{ name: 'channel', type: 'string', label: 'Channel', required: true }, { name: 'text', type: 'string', label: 'Message Text', required: true }], outputs: { messageId: 'string', ts: 'string' } },
      { key: 'update_message', name: 'Update Message', description: 'Update an existing message', inputs: [{ name: 'channel', type: 'string', label: 'Channel', required: true }, { name: 'ts', type: 'string', label: 'Message Timestamp', required: true }, { name: 'text', type: 'string', label: 'New Text', required: true }], outputs: { messageId: 'string' } },
    ],
    triggers: [
      { key: 'new_message', name: 'New Message', description: 'Triggered on new message', outputs: { text: 'string', user: 'string', channel: 'string' } },
    ],
    inputFields: [{ name: 'channel', type: 'string', label: 'Channel', required: true, description: 'Slack channel name or ID' }],
  },
  {
    key: 'openai',
    name: 'OpenAI',
    description: 'Access supported OpenAI language and embedding models',
    category: 'ai',
    logoUrl: '/integrations/openai.svg',
    isPremium: false,
    authTypes: ['api_key'],
    operations: [
      { key: 'chat_completion', name: 'Chat Completion', description: 'Generate text with GPT', inputs: [{ name: 'model', type: 'select', label: 'Model', required: true, options: ['gpt-6-luna', 'gpt-4o', 'gpt-4o-mini'] }, { name: 'messages', type: 'array', label: 'Messages', required: true }, { name: 'temperature', type: 'number', label: 'Temperature' }, { name: 'max_tokens', type: 'number', label: 'Max Tokens' }], outputs: { text: 'string', usage: 'object' } },
      { key: 'embedding', name: 'Create Embedding', description: 'Create text embeddings', inputs: [{ name: 'input', type: 'string', label: 'Input Text', required: true }, { name: 'model', type: 'select', label: 'Model', required: true, options: ['text-embedding-3-small', 'text-embedding-3-large'] }], outputs: { embedding: 'array', dimensions: 'number' } },
    ],
    triggers: [],
    inputFields: [],
  },
  {
    key: 'http_request',
    name: 'HTTP Request',
    description: 'Make HTTP requests to any API endpoint',
    category: 'utility',
    logoUrl: '/integrations/http.svg',
    isPremium: false,
    authTypes: ['bearer_token', 'api_key', 'basic_auth'],
    operations: [
      { key: 'request', name: 'Make Request', description: 'Send HTTP request', inputs: [{ name: 'url', type: 'string', label: 'URL', required: true }, { name: 'method', type: 'select', label: 'Method', required: true, options: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] }, { name: 'headers', type: 'object', label: 'Headers' }, { name: 'body', type: 'string', label: 'Body' }], outputs: { status: 'number', data: 'object', headers: 'object' } },
    ],
    triggers: [
      { key: 'webhook', name: 'Webhook', description: 'Receive HTTP webhook', outputs: { body: 'object', headers: 'object', query: 'object' } },
    ],
    inputFields: [],
  },
  {
    key: 'gmail',
    name: 'Gmail',
    description: 'Send and manage emails through Gmail',
    category: 'communication',
    logoUrl: '/integrations/gmail.svg',
    isPremium: false,
    authTypes: ['oauth2'],
    operations: [
      { key: 'send_email', name: 'Send Email', description: 'Send an email', inputs: [{ name: 'to', type: 'string', label: 'To', required: true }, { name: 'cc', type: 'string', label: 'Cc' }, { name: 'bcc', type: 'string', label: 'Bcc' }, { name: 'subject', type: 'string', label: 'Subject', required: true }, { name: 'body', type: 'string', label: 'Body', required: true }], outputs: { messageId: 'string', threadId: 'string', sent: 'boolean' } },
      { key: 'read_emails', name: 'Read Emails', description: 'Read inbox', inputs: [{ name: 'query', type: 'string', label: 'Query' }, { name: 'max_results', type: 'number', label: 'Max Results' }], outputs: { emails: 'array' } },
    ],
    triggers: [
      { key: 'new_email', name: 'New Email', description: 'Triggered on new email', outputs: { subject: 'string', from: 'string', body: 'string' } },
    ],
    inputFields: [{ name: 'email', type: 'string', label: 'Email Address', required: true }],
  },
{
    key: 'airtable',
    name: 'Airtable',
    description: 'Manage records in Airtable bases',
    category: 'database',
    logoUrl: '/integrations/airtable.svg',
    isPremium: false,
    authTypes: ['api_key'],
    operations: [
      { key: 'list_records', name: 'List Records', description: 'List records', inputs: [{ name: 'base_id', type: 'string', label: 'Base ID', required: true }, { name: 'table', type: 'string', label: 'Table', required: true }], outputs: { records: 'array' } },
      { key: 'create_record', name: 'Create Record', description: 'Create record', inputs: [{ name: 'base_id', type: 'string', label: 'Base ID', required: true }, { name: 'table', type: 'string', label: 'Table', required: true }, { name: 'fields', type: 'object', label: 'Fields', required: true }], outputs: { record: 'object' } },
    ],
    triggers: [
      { key: 'record_created', name: 'Record Created', description: 'On new record', outputs: { record: 'object' } },
    ],
    inputFields: [{ name: 'base_id', type: 'string', label: 'Base ID', required: true }],
  },
  {
    key: 'stripe',
    name: 'Stripe',
    description: 'Process payments and manage subscriptions',
    category: 'utility',
    logoUrl: '/integrations/stripe.svg',
    isPremium: false,
    authTypes: ['api_key'],
    operations: [
      { key: 'create_charge', name: 'Create Charge', description: 'Charge payment', inputs: [{ name: 'amount', type: 'number', label: 'Amount (cents)', required: true }, { name: 'currency', type: 'string', label: 'Currency', required: true }, { name: 'customer_id', type: 'string', label: 'Customer ID' }], outputs: { chargeId: 'string', status: 'string' } },
      { key: 'list_customers', name: 'List Customers', description: 'List customers', inputs: [{ name: 'limit', type: 'number', label: 'Limit' }], outputs: { customers: 'array' } },
    ],
    triggers: [
      { key: 'payment_succeeded', name: 'Payment Succeeded', description: 'On payment', outputs: { amount: 'number', customerId: 'string' } },
    ],
    inputFields: [],
  },
  {
    key: 'hubspot',
    name: 'HubSpot',
    description: 'Manage CRM contacts, deals, and companies',
    category: 'crm',
    logoUrl: '/integrations/hubspot.svg',
    isPremium: true,
    authTypes: ['api_key', 'oauth2'],
    operations: [
      { key: 'create_contact', name: 'Create Contact', description: 'Create CRM contact', inputs: [{ name: 'email', type: 'string', label: 'Email', required: true }, { name: 'first_name', type: 'string', label: 'First Name' }, { name: 'last_name', type: 'string', label: 'Last Name' }], outputs: { contactId: 'string' } },
      { key: 'update_deal', name: 'Update Deal', description: 'Update deal', inputs: [{ name: 'deal_id', type: 'string', label: 'Deal ID', required: true }, { name: 'properties', type: 'object', label: 'Properties', required: true }], outputs: { deal: 'object' } },
    ],
    triggers: [
      { key: 'deal_stage_changed', name: 'Deal Stage Changed', description: 'On deal stage change', outputs: { dealId: 'string', oldStage: 'string', newStage: 'string' } },
    ],
    inputFields: [],
  },
  {
    key: 'google_sheets',
    name: 'Google Sheets',
    description: 'Read and write Google Sheets data',
    category: 'database',
    logoUrl: '/integrations/google-sheets.svg',
    isPremium: false,
    authTypes: ['oauth2'],
    operations: [
      { key: 'read_rows', name: 'Read Rows', description: 'Read rows', inputs: [{ name: 'spreadsheet_id', type: 'string', label: 'Spreadsheet ID', required: true }, { name: 'range', type: 'string', label: 'Range', required: true }], outputs: { rows: 'array' } },
      { key: 'append_row', name: 'Append Row', description: 'Append row', inputs: [{ name: 'spreadsheet_id', type: 'string', label: 'Spreadsheet ID', required: true }, { name: 'range', type: 'string', label: 'Range', required: true }, { name: 'values', type: 'array', label: 'Values', required: true }], outputs: { updatedRange: 'string' } },
    ],
    triggers: [
      { key: 'row_updated', name: 'Row Updated', description: 'On row update', outputs: { row: 'object', range: 'string' } },
    ],
    inputFields: [{ name: 'spreadsheet_id', type: 'string', label: 'Spreadsheet ID', required: true }],
  },
  {
    key: 'google_calendar',
    name: 'Google Calendar',
    description: 'Create calendar events and invite people',
    category: 'communication',
    logoUrl: '/integrations/google-calendar.svg',
    isPremium: false,
    authTypes: ['oauth2'],
    operations: [
      { key: 'create_event', name: 'Create Event', description: 'Create an event', inputs: [{ name: 'summary', type: 'string', label: 'Title', required: true }, { name: 'start', type: 'string', label: 'Start (ISO 8601 with offset)', required: true }, { name: 'end', type: 'string', label: 'End (ISO 8601 with offset)', required: true }, { name: 'attendees', type: 'array', label: 'Attendee emails' }], outputs: { eventId: 'string', url: 'string' } },
    ],
    triggers: [],
    inputFields: [],
  },
  {
    key: 'zendesk',
    name: 'Zendesk',
    description: 'Read tickets, add replies and internal notes, and update status, priority and tags',
    category: 'communication',
    logoUrl: '/integrations/zendesk.svg',
    isPremium: false,
    authTypes: ['basic_auth', 'api_key'],
    operations: [
      { key: 'get_ticket', name: 'Get Ticket', description: 'Read a ticket', inputs: [{ name: 'subdomain', type: 'string', label: 'Subdomain', required: true }, { name: 'ticket_id', type: 'number', label: 'Ticket number', required: true }], outputs: { subject: 'string', description: 'string', status: 'string' } },
      { key: 'update_ticket', name: 'Update Ticket', description: 'Add a reply or note, change status, priority or tags', inputs: [{ name: 'subdomain', type: 'string', label: 'Subdomain', required: true }, { name: 'ticket_id', type: 'number', label: 'Ticket number', required: true }, { name: 'comment', type: 'string', label: 'Comment' }], outputs: { status: 'string', url: 'string' } },
    ],
    triggers: [],
    inputFields: [],
  },
  {
    key: 'freshdesk',
    name: 'Freshdesk',
    description: 'Read tickets, add replies and private notes, and update status, priority and tags',
    category: 'communication',
    logoUrl: '/integrations/freshdesk.svg',
    isPremium: false,
    authTypes: ['api_key'],
    operations: [
      { key: 'get_ticket', name: 'Get Ticket', description: 'Read a ticket', inputs: [{ name: 'domain', type: 'string', label: 'Domain', required: true }, { name: 'ticket_id', type: 'number', label: 'Ticket number', required: true }], outputs: { subject: 'string', description: 'string', status: 'string' } },
      { key: 'update_ticket', name: 'Update Ticket', description: 'Add a reply or note, change status, priority or tags', inputs: [{ name: 'domain', type: 'string', label: 'Domain', required: true }, { name: 'ticket_id', type: 'number', label: 'Ticket number', required: true }, { name: 'comment', type: 'string', label: 'Comment' }], outputs: { status: 'string', url: 'string' } },
    ],
    triggers: [],
    inputFields: [],
  },
  {
    key: 'helpscout',
    name: 'Help Scout',
    description: 'Read conversations, add replies and private notes, and change status and tags',
    category: 'communication',
    logoUrl: '/integrations/helpscout.svg',
    isPremium: false,
    authTypes: ['basic_auth'],
    operations: [
      { key: 'get_conversation', name: 'Get Conversation', description: 'Read a conversation', inputs: [{ name: 'conversation_id', type: 'number', label: 'Conversation number', required: true }], outputs: { subject: 'string', description: 'string', status: 'string' } },
      { key: 'update_conversation', name: 'Update Conversation', description: 'Add a reply or note, change status or tags', inputs: [{ name: 'conversation_id', type: 'number', label: 'Conversation number', required: true }, { name: 'comment', type: 'string', label: 'Comment' }], outputs: { status: 'string', url: 'string' } },
    ],
    triggers: [],
    inputFields: [],
  },
  {
    key: 'notion',
    name: 'Notion',
    description: 'Manage pages, databases, and content',
    category: 'utility',
    logoUrl: '/integrations/notion.svg',
    isPremium: false,
    authTypes: ['oauth2'],
    operations: [
      { key: 'create_page', name: 'Create Page', description: 'Create page', inputs: [{ name: 'parent_id', type: 'string', label: 'Parent ID', required: true }, { name: 'title', type: 'string', label: 'Title', required: true }, { name: 'content', type: 'string', label: 'Content' }], outputs: { pageId: 'string', url: 'string' } },
      { key: 'query_database', name: 'Query Database', description: 'Query database', inputs: [{ name: 'database_id', type: 'string', label: 'Database ID', required: true }, { name: 'filter', type: 'object', label: 'Filter' }], outputs: { results: 'array' } },
    ],
    triggers: [
      { key: 'page_updated', name: 'Page Updated', description: 'On page update', outputs: { pageId: 'string', title: 'string' } },
    ],
    inputFields: [],
  },
  {
    key: 'anthropic',
    name: 'Anthropic Claude',
    description: 'Access Claude AI models for reasoning',
    category: 'ai',
    logoUrl: '/integrations/anthropic.svg',
    isPremium: false,
    authTypes: ['api_key'],
    operations: [
      { key: 'message', name: 'Create Message', description: 'Claude message', inputs: [{ name: 'model', type: 'select', label: 'Model', required: true, options: ['claude-sonnet-5-5', 'claude-sonnet-5', 'claude-sonnet-4-6', 'claude-haiku-5-5', 'claude-opus-5-5'] }, { name: 'messages', type: 'array', label: 'Messages', required: true }, { name: 'max_tokens', type: 'number', label: 'Max Tokens', required: true }], outputs: { text: 'string', usage: 'object' } },
    ],
    triggers: [],
    inputFields: [],
  },
  {
    // Credential-only integration: the AI Agent node uses this API key for Gemini
    // text generation. No direct operations are exposed to agents or the connector UI.
    key: 'gemini',
    name: 'Google Gemini',
    description: 'Use Gemini models in AI Agent workflow nodes',
    category: 'ai',
    logoUrl: '/integrations/gemini.svg',
    isPremium: false,
    authTypes: ['api_key'],
    operations: [],
    triggers: [],
    inputFields: [],
  },
  {
    key: 'twilio',
    name: 'Twilio',
    description: 'Send SMS and WhatsApp messages and manage phone calls',
    category: 'communication',
    logoUrl: '/integrations/twilio.svg',
    isPremium: false,
    authTypes: ['api_key', 'basic_auth'],
    operations: [
      { key: 'send_sms', name: 'Send SMS', description: 'Send SMS', inputs: [{ name: 'to', type: 'string', label: 'To', required: true }, { name: 'from', type: 'string', label: 'From', required: true }, { name: 'body', type: 'string', label: 'Body', required: true }], outputs: { messageSid: 'string', status: 'string' } },
      { key: 'send_whatsapp', name: 'Send WhatsApp message', description: 'Send a WhatsApp message via the Twilio WhatsApp Business API. The To and From numbers may be bare E.164 or use the whatsapp: prefix.', inputs: [{ name: 'to', type: 'string', label: 'To (WhatsApp number, E.164)', required: true }, { name: 'from', type: 'string', label: 'From (Twilio WhatsApp sender)', required: true }, { name: 'body', type: 'string', label: 'Message', required: true }], outputs: { messageSid: 'string', status: 'string' } },
    ],
    triggers: [
      { key: 'incoming_sms', name: 'Incoming SMS', description: 'On incoming SMS', outputs: { from: 'string', body: 'string' } },
    ],
    inputFields: [],
  },
  {
    key: 'shopify',
    name: 'Shopify',
    description: 'Read and update Shopify orders, products, fulfillments and inventory',
    category: 'ecommerce',
    logoUrl: '/integrations/shopify.svg',
    isPremium: false,
    authTypes: ['api_key'],
    operations: [
      { key: 'get_order', name: 'Get Order', description: 'Get a single Shopify order by id', inputs: [{ name: 'order_id', type: 'string', label: 'Order ID', required: true }], outputs: { order: 'object' } },
      { key: 'list_orders', name: 'List Orders', description: 'List recent Shopify orders', inputs: [{ name: 'limit', type: 'number', label: 'Limit (max 250)' }, { name: 'status', type: 'string', label: 'Status filter' }, { name: 'financial_status', type: 'string', label: 'Financial status filter' }], outputs: { orders: 'array' } },
      { key: 'update_order_tags', name: 'Update Order Tags', description: 'Replace the tags on a Shopify order. Writes data — put a Human Approval step before this.', inputs: [{ name: 'order_id', type: 'string', label: 'Order ID', required: true }, { name: 'tags', type: 'string', label: 'Tags (comma-separated)', required: true }], outputs: { order: 'object', tags: 'string' } },
      { key: 'get_product', name: 'Get Product', description: 'Get a single Shopify product with variants and inventory', inputs: [{ name: 'product_id', type: 'string', label: 'Product ID', required: true }], outputs: { product: 'object' } },
      { key: 'list_products', name: 'List Products', description: 'List recent Shopify products', inputs: [{ name: 'limit', type: 'number', label: 'Limit (max 250)' }], outputs: { products: 'array' } },
      { key: 'update_product_inventory', name: 'Update Product Variant Inventory', description: 'Set the available quantity at a location for a variant. Writes data — put a Human Approval step before this.', inputs: [{ name: 'inventory_item_id', type: 'string', label: 'Inventory Item ID', required: true }, { name: 'location_id', type: 'string', label: 'Location ID', required: true }, { name: 'available', type: 'number', label: 'Available quantity', required: true }], outputs: { inventory_level: 'object' } },
      { key: 'create_fulfillment', name: 'Create Fulfillment', description: 'Mark line items on a Shopify order as fulfilled with a tracking number. Writes data — put a Human Approval step before this.', inputs: [{ name: 'order_id', type: 'string', label: 'Order ID', required: true }, { name: 'tracking_number', type: 'string', label: 'Tracking number', required: true }, { name: 'tracking_url', type: 'string', label: 'Tracking URL' }, { name: 'tracking_company', type: 'string', label: 'Tracking company' }, { name: 'line_items', type: 'array', label: 'Line items (optional)' }], outputs: { fulfillment: 'object' } },
    ],
    triggers: [
      { key: 'order_created', name: 'Order Created', description: 'On a new Shopify order (use a webhook_trigger node pointed at your Shopify webhook)', outputs: { order: 'object' } },
    ],
    inputFields: [{ name: 'shop', type: 'string', label: 'Shop domain (e.g. acme.myshopify.com)', required: true }],
  },
  {
    key: 'github',
    name: 'GitHub',
    description: 'Manage repos, issues, and pull requests',
    category: 'developer',
    logoUrl: '/integrations/github.svg',
    isPremium: false,
    authTypes: ['bearer_token'],
    operations: [
      { key: 'create_issue', name: 'Create Issue', description: 'Create issue', inputs: [{ name: 'owner', type: 'string', label: 'Owner', required: true }, { name: 'repo', type: 'string', label: 'Repo', required: true }, { name: 'title', type: 'string', label: 'Title', required: true }, { name: 'body', type: 'string', label: 'Body' }], outputs: { issueNumber: 'number', url: 'string' } },
      { key: 'list_prs', name: 'List PRs', description: 'List pull requests', inputs: [{ name: 'owner', type: 'string', label: 'Owner', required: true }, { name: 'repo', type: 'string', label: 'Repo', required: true }, { name: 'state', type: 'select', label: 'State', options: ['open', 'closed', 'all'] }], outputs: { pullRequests: 'array' } },
    ],
    triggers: [
      { key: 'push', name: 'Push Event', description: 'On push', outputs: { ref: 'string', commits: 'array' } },
      { key: 'pull_request', name: 'Pull Request', description: 'On PR events', outputs: { action: 'string', number: 'number', title: 'string' } },
    ],
    inputFields: [],
  },
  {
    key: 's3',
    name: 'AWS S3',
    description: 'Upload, download, and manage S3 objects',
    category: 'storage',
    logoUrl: '/integrations/s3.svg',
    isPremium: false,
    authTypes: ['api_key'],
    operations: [
      { key: 'upload', name: 'Upload File', description: 'Upload file', inputs: [{ name: 'bucket', type: 'string', label: 'Bucket', required: true }, { name: 'key', type: 'string', label: 'Key', required: true }, { name: 'body', type: 'string', label: 'Body', required: true }], outputs: { url: 'string', etag: 'string' } },
      { key: 'download', name: 'Download File', description: 'Download file', inputs: [{ name: 'bucket', type: 'string', label: 'Bucket', required: true }, { name: 'key', type: 'string', label: 'Key', required: true }], outputs: { body: 'string', size: 'number' } },
    ],
    triggers: [],
    inputFields: [{ name: 'bucket', type: 'string', label: 'Bucket', required: true }],
  },
  {
    key: 'salesforce',
    name: 'Salesforce',
    description: 'Manage CRM data in Salesforce',
    category: 'crm',
    logoUrl: '/integrations/salesforce.svg',
    isPremium: true,
    authTypes: ['oauth2'],
    operations: [
      { key: 'query', name: 'SOQL Query', description: 'Run SOQL', inputs: [{ name: 'query', type: 'string', label: 'SOQL Query', required: true }], outputs: { records: 'array' } },
      { key: 'update_record', name: 'Update Record', description: 'Update record', inputs: [{ name: 'object_type', type: 'string', label: 'Object Type', required: true }, { name: 'record_id', type: 'string', label: 'Record ID', required: true }, { name: 'fields', type: 'object', label: 'Fields', required: true }], outputs: { success: 'boolean' } },
    ],
    triggers: [
      { key: 'record_created', name: 'Record Created', description: 'On new record', outputs: { objectType: 'string', record: 'object' } },
    ],
    inputFields: [],
  },
  {
    key: 'sendgrid',
    name: 'SendGrid',
    description: 'Send marketing and transactional emails',
    category: 'marketing',
    logoUrl: '/integrations/sendgrid.svg',
    isPremium: false,
    authTypes: ['api_key'],
    operations: [
      { key: 'send_email', name: 'Send Email', description: 'Send email', inputs: [{ name: 'to', type: 'string', label: 'To', required: true }, { name: 'from', type: 'string', label: 'From', required: true }, { name: 'subject', type: 'string', label: 'Subject', required: true }, { name: 'html', type: 'string', label: 'HTML Body', required: true }], outputs: { messageId: 'string' } },
    ],
    triggers: [],
    inputFields: [],
  },
]

// Inline operations are implemented in integration-manager.ts, not the registry.
const INLINE_OPERATIONS: Readonly<Record<string, ReadonlySet<string>>> = {
  slack: new Set(['send_message']),
  openai: new Set(['chat_completion']),
  anthropic: new Set(['message']),
}

function isOperationRuntimeAvailable(integrationKey: string, operationKey: string): boolean {
  return listRuntimeOperations(integrationKey).includes(operationKey)
    || INLINE_OPERATIONS[integrationKey]?.has(operationKey) === true
}

function withRuntimeCapabilities(manifest: IntegrationManifest): IntegrationManifest {
  return {
    ...manifest,
    operations: manifest.operations.map(operation => ({
      ...operation,
      runtimeAvailable: isOperationRuntimeAvailable(manifest.key, operation.key),
    })),
  }
}

// Initialize
for (const m of BUILTIN_MANIFESTS) {
  manifests.set(m.key, m)
}

export function loadIntegrationManifest(key: string): IntegrationManifest | null {
  const manifest = manifests.get(key)
  return manifest ? withRuntimeCapabilities(manifest) : null
}

export function list(): IntegrationManifest[] {
  return Array.from(manifests.values(), withRuntimeCapabilities)
}

export function listByCategory(category: IntegrationCategory): IntegrationManifest[] {
  return list().filter(m => m.category === category)
}

export function getCategories(): string[] {
  return [...new Set(list().map(m => m.category))]
}

export type { InputField, OperationDef, TriggerDef }
