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
    key: 'paystack',
    name: 'Paystack',
    description: 'Verify Paystack transactions, fetch and create customers, refund charges, list banks for NGN/GHS/ZAR/KES transfers',
    category: 'utility',
    logoUrl: '/integrations/paystack.svg',
    isPremium: false,
    authTypes: ['api_key'],
    operations: [
      { key: 'verify_transaction', name: 'Verify Transaction', description: 'Verify a Paystack transaction by reference', inputs: [{ name: 'reference', type: 'string', label: 'Transaction reference', required: true }], outputs: { status: 'string', amount: 'number', currency: 'string', customer: 'object' } },
      { key: 'list_transactions', name: 'List Transactions', description: 'List recent Paystack transactions', inputs: [{ name: 'perPage', type: 'number', label: 'Page size (max 100)' }, { name: 'status', type: 'string', label: 'Status filter' }, { name: 'from', type: 'string', label: 'From (YYYY-MM-DD)' }, { name: 'to', type: 'string', label: 'To (YYYY-MM-DD)' }], outputs: { transactions: 'array' } },
      { key: 'get_customer', name: 'Get Customer', description: 'Get a Paystack customer by id or customer code', inputs: [{ name: 'customer_id', type: 'string', label: 'Customer ID or code', required: true }], outputs: { customer: 'object' } },
      { key: 'create_customer', name: 'Create Customer', description: 'Create a Paystack customer. Writes data — put a Human Approval step before this.', inputs: [{ name: 'email', type: 'string', label: 'Email', required: true }, { name: 'first_name', type: 'string', label: 'First name' }, { name: 'last_name', type: 'string', label: 'Last name' }, { name: 'phone', type: 'string', label: 'Phone' }], outputs: { customer: 'object' } },
      { key: 'initiate_refund', name: 'Initiate Refund', description: 'Refund a Paystack transaction by reference. Writes data — put a Human Approval step before this.', inputs: [{ name: 'reference', type: 'string', label: 'Transaction reference', required: true }, { name: 'amount', type: 'number', label: 'Amount (smallest currency unit)' }, { name: 'note', type: 'string', label: 'Refund note' }], outputs: { refund: 'object' } },
      { key: 'list_banks', name: 'List Banks', description: 'List banks for a country (nigeria, ghana, south_africa, kenya)', inputs: [{ name: 'country', type: 'string', label: 'Country' }], outputs: { banks: 'array' } },
    ],
    triggers: [
      { key: 'charge_success', name: 'Charge Success', description: 'On a successful Paystack charge (use a webhook_trigger node pointed at your Paystack webhook)', outputs: { reference: 'string', amount: 'number', customer: 'object' } },
    ],
    inputFields: [],
  },
  {
    key: 'flutterwave',
    name: 'Flutterwave',
    description: 'Verify Flutterwave transactions, fetch and create customers, refund charges, get wallet balance',
    category: 'utility',
    logoUrl: '/integrations/flutterwave.svg',
    isPremium: false,
    authTypes: ['api_key'],
    operations: [
      { key: 'verify_transaction', name: 'Verify Transaction', description: 'Verify a Flutterwave transaction by id', inputs: [{ name: 'transaction_id', type: 'string', label: 'Transaction ID', required: true }], outputs: { status: 'string', amount: 'number', currency: 'string', customer: 'object' } },
      { key: 'list_transactions', name: 'List Transactions', description: 'List recent Flutterwave transactions', inputs: [{ name: 'perPage', type: 'number', label: 'Page size (max 100)' }, { name: 'status', type: 'string', label: 'Status filter' }], outputs: { transactions: 'array' } },
      { key: 'initiate_refund', name: 'Initiate Refund', description: 'Refund a Flutterwave transaction by id. Writes data — put a Human Approval step before this.', inputs: [{ name: 'transaction_id', type: 'string', label: 'Transaction ID', required: true }, { name: 'amount', type: 'number', label: 'Amount' }, { name: 'comments', type: 'string', label: 'Comments' }], outputs: { refund: 'object' } },
      { key: 'get_customer', name: 'Get Customer', description: 'Get a Flutterwave customer by id', inputs: [{ name: 'customer_id', type: 'string', label: 'Customer ID', required: true }], outputs: { customer: 'object' } },
      { key: 'create_customer', name: 'Create Customer', description: 'Create a Flutterwave customer. Writes data — put a Human Approval step before this.', inputs: [{ name: 'email', type: 'string', label: 'Email', required: true }, { name: 'first_name', type: 'string', label: 'First name' }, { name: 'last_name', type: 'string', label: 'Last name' }, { name: 'phone', type: 'string', label: 'Phone' }], outputs: { customer: 'object' } },
      { key: 'get_balance', name: 'Get Wallet Balance', description: 'Get the Flutterwave wallet balances for each currency', inputs: [], outputs: { balances: 'array' } },
    ],
    triggers: [
      { key: 'charge_completed', name: 'Charge Completed', description: 'On a successful Flutterwave charge (use a webhook_trigger node pointed at your Flutterwave webhook)', outputs: { transaction_id: 'string', amount: 'number', customer: 'object' } },
    ],
    inputFields: [],
  },
  {
    key: 'mpesa',
    name: 'M-Pesa',
    description: 'Query M-Pesa account balance, get transaction status, reverse a transaction, and send an STK Push payment prompt via the Safaricom Daraja API',
    category: 'utility',
    logoUrl: '/integrations/mpesa.svg',
    isPremium: false,
    authTypes: ['api_key', 'basic_auth'],
    operations: [
      { key: 'query_balance', name: 'Query Account Balance', description: 'Query the M-Pesa account balance for the configured shortcode', inputs: [{ name: 'shortcode', type: 'string', label: 'Shortcode', required: true }, { name: 'initiator', type: 'string', label: 'Initiator name' }, { name: 'security_credential', type: 'string', label: 'Security credential (encrypted with the Safaricom cert)', required: true }, { name: 'queue_timeout_url', type: 'string', label: 'Queue timeout URL' }, { name: 'result_url', type: 'string', label: 'Result URL' }], outputs: { response: 'object' } },
      { key: 'get_transaction_status', name: 'Get Transaction Status', description: 'Query the status of an M-Pesa transaction by id', inputs: [{ name: 'transaction_id', type: 'string', label: 'Transaction ID', required: true }, { name: 'party_a', type: 'string', label: 'Originator shortcode', required: true }, { name: 'security_credential', type: 'string', label: 'Security credential', required: true }], outputs: { response: 'object' } },
      { key: 'reverse_transaction', name: 'Reverse Transaction', description: 'Reverse an M-Pesa transaction. Writes data — put a Human Approval step before this.', inputs: [{ name: 'transaction_id', type: 'string', label: 'Transaction ID', required: true }, { name: 'receiver_party', type: 'string', label: 'Receiver shortcode', required: true }, { name: 'security_credential', type: 'string', label: 'Security credential', required: true }, { name: 'amount', type: 'number', label: 'Amount' }], outputs: { response: 'object' } },
      { key: 'stk_push', name: 'STK Push (Payment Prompt)', description: 'Prompt a customer to enter their M-Pesa PIN to authorise a payment. Writes data — put a Human Approval step before this.', inputs: [{ name: 'business_short_code', type: 'string', label: 'Business shortcode', required: true }, { name: 'phone', type: 'string', label: 'Customer phone (2547XXXXXXXX)', required: true }, { name: 'amount', type: 'number', label: 'Amount', required: true }, { name: 'passkey', type: 'string', label: 'M-Pesa passkey', required: true }, { name: 'callback_url', type: 'string', label: 'Callback URL', required: true }, { name: 'account_reference', type: 'string', label: 'Account reference' }, { name: 'transaction_desc', type: 'string', label: 'Transaction description' }], outputs: { response: 'object' } },
    ],
    triggers: [
      { key: 'stk_callback', name: 'STK Push Callback', description: 'On the result of an STK Push prompt (use a webhook_trigger node pointed at your M-Pesa callback URL)', outputs: { response: 'object' } },
    ],
    inputFields: [{ name: 'shortcode', type: 'string', label: 'Shortcode' }, { name: 'passkey', type: 'string', label: 'M-Pesa passkey' }],
  },
  {
    key: 'quickbooks',
    name: 'QuickBooks',
    description: 'Read and write QuickBooks Online accounting data (invoices, customers, payments) using the customer\'s own QuickBooks app credentials',
    category: 'accounting',
    logoUrl: '/integrations/quickbooks.svg',
    isPremium: false,
    authTypes: ['oauth2'],
    operations: [
      { key: 'get_invoice', name: 'Get Invoice', description: 'Get a single QuickBooks invoice by id', inputs: [{ name: 'invoice_id', type: 'string', label: 'Invoice ID', required: true }], outputs: { invoice: 'object' } },
      { key: 'list_invoices', name: 'List Invoices', description: 'List recent QuickBooks invoices (max 1000 per page)', inputs: [{ name: 'limit', type: 'number', label: 'Page size (max 1000)' }], outputs: { invoices: 'array' } },
      { key: 'create_invoice', name: 'Create Invoice', description: 'Create a QuickBooks invoice. Writes data — put a Human Approval step before this.', inputs: [{ name: 'customer_id', type: 'string', label: 'Customer ID', required: true }, { name: 'line', type: 'array', label: 'Line items (QuickBooks Line array)', required: true }, { name: 'currency', type: 'string', label: 'Currency code' }, { name: 'private_note', type: 'string', label: 'Private note' }], outputs: { invoice: 'object' } },
      { key: 'get_customer', name: 'Get Customer', description: 'Get a single QuickBooks customer by id', inputs: [{ name: 'customer_id', type: 'string', label: 'Customer ID', required: true }], outputs: { customer: 'object' } },
      { key: 'list_customers', name: 'List Customers', description: 'List recent QuickBooks customers (max 1000 per page)', inputs: [{ name: 'limit', type: 'number', label: 'Page size (max 1000)' }], outputs: { customers: 'array' } },
      { key: 'create_payment', name: 'Create Payment', description: 'Record a QuickBooks payment against an invoice. Writes data — put a Human Approval step before this.', inputs: [{ name: 'customer_id', type: 'string', label: 'Customer ID', required: true }, { name: 'total', type: 'number', label: 'Total amount', required: true }, { name: 'currency', type: 'string', label: 'Currency' }], outputs: { payment: 'object' } },
    ],
    triggers: [],
    inputFields: [{ name: 'clientId', type: 'string', label: 'QuickBooks app Client ID', required: true }, { name: 'clientSecret', type: 'string', label: 'QuickBooks app Client Secret', required: true }, { name: 'refreshToken', type: 'string', label: 'Refresh token', required: true }, { name: 'realmId', type: 'string', label: 'QuickBooks company realm id', required: true }],
  },
  {
    key: 'xero',
    name: 'Xero',
    description: 'Read and write Xero accounting data (invoices, contacts, payments) using the customer\'s own Xero app credentials',
    category: 'accounting',
    logoUrl: '/integrations/xero.svg',
    isPremium: false,
    authTypes: ['oauth2'],
    operations: [
      { key: 'get_invoice', name: 'Get Invoice', description: 'Get a single Xero invoice by id', inputs: [{ name: 'invoice_id', type: 'string', label: 'Invoice ID', required: true }], outputs: { invoices: 'array' } },
      { key: 'list_invoices', name: 'List Invoices', description: 'List recent Xero invoices (max 100 per page)', inputs: [{ name: 'limit', type: 'number', label: 'Page size (max 100)' }, { name: 'status', type: 'string', label: 'Status filter' }], outputs: { invoices: 'array' } },
      { key: 'create_invoice', name: 'Create Invoice', description: 'Create a Xero invoice. Writes data — put a Human Approval step before this.', inputs: [{ name: 'Contact', type: 'object', label: 'Contact (with ContactID or Name)', required: true }, { name: 'LineItems', type: 'array', label: 'Line items array', required: true }, { name: 'type', type: 'string', label: 'Type (ACCREC or ACCPAY)' }, { name: 'reference', type: 'string', label: 'Reference' }, { name: 'status', type: 'string', label: 'Status (DRAFT, AUTHORISED, etc.)' }], outputs: { invoices: 'array' } },
      { key: 'get_contact', name: 'Get Contact', description: 'Get a single Xero contact by id', inputs: [{ name: 'contact_id', type: 'string', label: 'Contact ID', required: true }], outputs: { contacts: 'array' } },
      { key: 'list_contacts', name: 'List Contacts', description: 'List recent Xero contacts (max 100 per page)', inputs: [{ name: 'limit', type: 'number', label: 'Page size (max 100)' }], outputs: { contacts: 'array' } },
      { key: 'create_payment', name: 'Create Payment', description: 'Record a Xero payment against an invoice. Writes data — put a Human Approval step before this.', inputs: [{ name: 'invoice_id', type: 'string', label: 'Invoice ID', required: true }, { name: 'Account', type: 'object', label: 'Account (with AccountID)', required: true }, { name: 'amount', type: 'number', label: 'Amount', required: true }, { name: 'reference', type: 'string', label: 'Reference' }], outputs: { payments: 'array' } },
    ],
    triggers: [],
    inputFields: [{ name: 'clientId', type: 'string', label: 'Xero app Client ID', required: true }, { name: 'clientSecret', type: 'string', label: 'Xero app Client Secret', required: true }, { name: 'refreshToken', type: 'string', label: 'Refresh token', required: true }, { name: 'tenantId', type: 'string', label: 'Xero tenant id', required: true }],
  },
  {
    key: 'calendly',
    name: 'Calendly',
    description: 'Read event types, list and get scheduled events, cancel events, and create one-off meeting invites on the customer\'s Calendly account',
    category: 'utility',
    logoUrl: '/integrations/calendly.svg',
    isPremium: false,
    authTypes: ['api_key'],
    operations: [
      { key: 'get_user', name: 'Get User', description: 'Get the Calendly user the access token belongs to (used to fetch the user URI for other calls)', inputs: [], outputs: { user: 'object' } },
      { key: 'list_event_types', name: 'List Event Types', description: 'List the user\'s Calendly event types', inputs: [{ name: 'user', type: 'string', label: 'User URI' }, { name: 'page_size', type: 'number', label: 'Page size (max 100)' }], outputs: { event_types: 'array' } },
      { key: 'list_events', name: 'List Scheduled Events', description: 'List the user\'s upcoming Calendly events', inputs: [{ name: 'user', type: 'string', label: 'User URI' }, { name: 'status', type: 'string', label: 'Status filter (active, canceled)' }, { name: 'min_start_time', type: 'string', label: 'Min start time (ISO)' }, { name: 'max_start_time', type: 'string', label: 'Max start time (ISO)' }, { name: 'page_size', type: 'number', label: 'Page size (max 100)' }], outputs: { events: 'array' } },
      { key: 'get_event', name: 'Get Scheduled Event', description: 'Get a single Calendly scheduled event by URI', inputs: [{ name: 'uri', type: 'string', label: 'Event URI', required: true }], outputs: { event: 'object' } },
      { key: 'cancel_event', name: 'Cancel Scheduled Event', description: 'Cancel a Calendly scheduled event. Writes data — put a Human Approval step before this.', inputs: [{ name: 'uri', type: 'string', label: 'Event URI', required: true }, { name: 'reason', type: 'string', label: 'Cancellation reason' }], outputs: { event: 'object' } },
      { key: 'create_one_off_invite', name: 'Create One-Off Meeting Invite', description: 'Create a single-use Calendly invite for a guest. Writes data — put a Human Approval step before this.', inputs: [{ name: 'start_time', type: 'string', label: 'Start time (ISO)', required: true }, { name: 'end_time', type: 'string', label: 'End time (ISO)', required: true }, { name: 'event_type', type: 'string', label: 'Event type URI', required: true }, { name: 'invitees', type: 'array', label: 'Invitee email addresses' }, { name: 'location', type: 'string', label: 'Location' }, { name: 'timezone', type: 'string', label: 'Timezone' }], outputs: { invite: 'object' } },
    ],
    triggers: [
      { key: 'invitee_created', name: 'Invitee Created', description: 'On a new Calendly booking (use a webhook_trigger node pointed at your Calendly webhook)', outputs: { event: 'object', invitee: 'object' } },
    ],
    inputFields: [],
  },
  {
    key: 'typeform',
    name: 'Typeform',
    description: 'Read Typeform form definitions and submitted responses on the customer\'s account',
    category: 'utility',
    logoUrl: '/integrations/typeform.svg',
    isPremium: false,
    authTypes: ['api_key'],
    operations: [
      { key: 'get_form', name: 'Get Form', description: 'Get a single Typeform form definition by id', inputs: [{ name: 'form_id', type: 'string', label: 'Form ID', required: true }], outputs: { form: 'object' } },
      { key: 'list_forms', name: 'List Forms', description: 'List the customer\'s Typeform forms (max 200 per page)', inputs: [{ name: 'page_size', type: 'number', label: 'Page size (max 200)' }, { name: 'search', type: 'string', label: 'Search query' }], outputs: { forms: 'array', total_items: 'number', page_count: 'number' } },
      { key: 'get_responses', name: 'List Responses', description: 'List submitted responses for a Typeform form', inputs: [{ name: 'form_id', type: 'string', label: 'Form ID', required: true }, { name: 'page_size', type: 'number', label: 'Page size (max 1000)' }, { name: 'since', type: 'string', label: 'Since (YYYY-MM-DD HH:MM:SS)' }, { name: 'until', type: 'string', label: 'Until (YYYY-MM-DD HH:MM:SS)' }, { name: 'completed', type: 'boolean', label: 'Only completed' }], outputs: { responses: 'array', total_items: 'number', page_count: 'number' } },
      { key: 'get_response', name: 'Get Response', description: 'Get a single Typeform response by token', inputs: [{ name: 'form_id', type: 'string', label: 'Form ID', required: true }, { name: 'response_id', type: 'string', label: 'Response token', required: true }], outputs: { response: 'object' } },
    ],
    triggers: [
      { key: 'form_submitted', name: 'Form Submitted', description: 'On a new Typeform submission (use a webhook_trigger node pointed at your Typeform webhook)', outputs: { form_id: 'string', response: 'object' } },
    ],
    inputFields: [],
  },
  {
    key: 'google_forms',
    name: 'Google Forms',
    description: 'List Google Forms and read submitted responses on the customer\'s account (reuses the Google OAuth2 credential)',
    category: 'utility',
    logoUrl: '/integrations/google-forms.svg',
    isPremium: false,
    authTypes: ['oauth2'],
    operations: [
      { key: 'get_form', name: 'Get Form', description: 'Get a single Google Form definition by id', inputs: [{ name: 'form_id', type: 'string', label: 'Form ID', required: true }], outputs: { form: 'object' } },
      { key: 'list_forms', name: 'List Forms', description: 'List Google Forms owned by the user (uses the Drive API; max 100 per page)', inputs: [{ name: 'page_size', type: 'number', label: 'Page size (max 100)' }], outputs: { forms: 'array' } },
      { key: 'get_responses', name: 'List Responses', description: 'List submitted responses for a Google Form (max 5000 per page)', inputs: [{ name: 'form_id', type: 'string', label: 'Form ID', required: true }, { name: 'page_size', type: 'number', label: 'Page size (max 5000)' }, { name: 'filter', type: 'string', label: 'Filter expression' }], outputs: { responses: 'array' } },
    ],
    triggers: [
      { key: 'form_submitted', name: 'Form Submitted', description: 'On a new Google Forms submission (use a webhook_trigger node pointed at your Apps Script webhook)', outputs: { form_id: 'string', response: 'object' } },
    ],
    inputFields: [],
  },
  {
    key: 'zoom',
    name: 'Zoom',
    description: 'Create meetings, list meetings, and list cloud recordings on the customer\'s Zoom account (Server-to-Server OAuth)',
    category: 'communication',
    logoUrl: '/integrations/zoom.svg',
    isPremium: false,
    authTypes: ['oauth2'],
    operations: [
      { key: 'get_user', name: 'Get User', description: 'Get the Zoom user the access token belongs to (use "me" or an email)', inputs: [{ name: 'user_id', type: 'string', label: 'User id or email (use "me" for self)' }], outputs: { user: 'object' } },
      { key: 'create_meeting', name: 'Create Meeting', description: 'Schedule a Zoom meeting. Writes data — put a Human Approval step before this.', inputs: [{ name: 'user_id', type: 'string', label: 'Host user id (use "me" for self)' }, { name: 'topic', type: 'string', label: 'Topic', required: true }, { name: 'type', type: 'number', label: 'Meeting type (2=scheduled, 3=recurring-no-fixed-time, 8=recurring-fixed-time)' }, { name: 'start_time', type: 'string', label: 'Start time (ISO)' }, { name: 'duration', type: 'number', label: 'Duration (minutes)' }, { name: 'timezone', type: 'string', label: 'Timezone' }, { name: 'agenda', type: 'string', label: 'Agenda' }, { name: 'password', type: 'string', label: 'Password' }], outputs: { meeting: 'object' } },
      { key: 'list_meetings', name: 'List Meetings', description: 'List scheduled meetings for a Zoom user (max 300 per page)', inputs: [{ name: 'user_id', type: 'string', label: 'User id (use "me" for self)' }, { name: 'page_size', type: 'number', label: 'Page size (max 300)' }, { name: 'type', type: 'string', label: 'Type filter (scheduled, live, upcoming)' }], outputs: { meetings: 'array', total_records: 'number' } },
      { key: 'get_meeting', name: 'Get Meeting', description: 'Get a single Zoom meeting by id', inputs: [{ name: 'meeting_id', type: 'string', label: 'Meeting ID', required: true }], outputs: { meeting: 'object' } },
      { key: 'list_recordings', name: 'List Recordings', description: 'List cloud recordings for a Zoom user (max 300 per page)', inputs: [{ name: 'user_id', type: 'string', label: 'User id (use "me" for self)' }, { name: 'page_size', type: 'number', label: 'Page size (max 300)' }, { name: 'from', type: 'string', label: 'From (YYYY-MM-DD)' }, { name: 'to', type: 'string', label: 'To (YYYY-MM-DD)' }], outputs: { meetings: 'array', total_records: 'number' } },
    ],
    triggers: [],
    inputFields: [{ name: 'accountId', type: 'string', label: 'Zoom Server-to-Server OAuth Account ID', required: true }, { name: 'clientId', type: 'string', label: 'Zoom app Client ID', required: true }, { name: 'clientSecret', type: 'string', label: 'Zoom app Client Secret', required: true }],
  },
  {
    key: 'jira',
    name: 'Jira',
    description: 'Read and create Jira Cloud issues, search via JQL, add comments, and list transitions on the customer\'s site (Basic auth with email + API token)',
    category: 'developer',
    logoUrl: '/integrations/jira.svg',
    isPremium: false,
    authTypes: ['basic_auth'],
    operations: [
      { key: 'get_issue', name: 'Get Issue', description: 'Get a single Jira issue by key (e.g. PROJ-123)', inputs: [{ name: 'issue_key', type: 'string', label: 'Issue key', required: true }], outputs: { issue: 'object' } },
      { key: 'create_issue', name: 'Create Issue', description: 'Create a Jira issue. Writes data — put a Human Approval step before this.', inputs: [{ name: 'project_key', type: 'string', label: 'Project key', required: true }, { name: 'summary', type: 'string', label: 'Summary (title)', required: true }, { name: 'issue_type', type: 'string', label: 'Issue type name (Task, Bug, Story, etc.)' }, { name: 'description', type: 'string', label: 'Description (plain text)' }, { name: 'assignee_email', type: 'string', label: 'Assignee email' }, { name: 'labels', type: 'array', label: 'Labels' }, { name: 'priority', type: 'string', label: 'Priority name' }], outputs: { issue: 'object' } },
      { key: 'search_issues', name: 'Search Issues (JQL)', description: 'Run a JQL query against Jira and return the matching issues (max 100 per page)', inputs: [{ name: 'jql', type: 'string', label: 'JQL query', required: true }, { name: 'max_results', type: 'number', label: 'Max results (max 100)' }, { name: 'fields', type: 'array', label: 'Fields to return' }], outputs: { issues: 'array', total: 'number' } },
      { key: 'add_comment', name: 'Add Comment', description: 'Add a comment to a Jira issue. Writes data — put a Human Approval step before this.', inputs: [{ name: 'issue_key', type: 'string', label: 'Issue key', required: true }, { name: 'comment', type: 'string', label: 'Comment text', required: true }], outputs: { comment: 'object' } },
      { key: 'list_transitions', name: 'List Transitions', description: 'List the available status transitions for a Jira issue', inputs: [{ name: 'issue_key', type: 'string', label: 'Issue key', required: true }], outputs: { transitions: 'array' } },
    ],
    triggers: [],
    inputFields: [{ name: 'site', type: 'string', label: 'Jira site (e.g. acme or acme.atlassian.net)', required: true }],
  },
  {
    key: 'linear',
    name: 'Linear',
    description: 'Read and create Linear issues, list teams, and add comments (GraphQL API with a Personal API key)',
    category: 'developer',
    logoUrl: '/integrations/linear.svg',
    isPremium: false,
    authTypes: ['api_key'],
    operations: [
      { key: 'get_issue', name: 'Get Issue', description: 'Get a single Linear issue by id (UUID) or identifier (e.g. ENG-123)', inputs: [{ name: 'issue_id', type: 'string', label: 'Issue UUID or identifier', required: true }], outputs: { issue: 'object' } },
      { key: 'create_issue', name: 'Create Issue', description: 'Create a Linear issue. Writes data — put a Human Approval step before this.', inputs: [{ name: 'team_id', type: 'string', label: 'Team UUID', required: true }, { name: 'title', type: 'string', label: 'Title', required: true }, { name: 'description', type: 'string', label: 'Description (markdown)' }, { name: 'assignee_id', type: 'string', label: 'Assignee UUID' }, { name: 'priority', type: 'number', label: 'Priority (0=urgent, 1=high, 2=medium, 3=low, 4=no priority)' }, { name: 'label_ids', type: 'array', label: 'Label UUIDs' }], outputs: { issue: 'object' } },
      { key: 'list_issues', name: 'List Issues', description: 'List recent Linear issues for a team (max 50 per page)', inputs: [{ name: 'team_id', type: 'string', label: 'Team UUID', required: true }, { name: 'first', type: 'number', label: 'Page size (max 50)' }, { name: 'filter', type: 'string', label: 'GraphQL filter expression' }], outputs: { issues: 'array' } },
      { key: 'add_comment', name: 'Add Comment', description: 'Add a comment to a Linear issue. Writes data — put a Human Approval step before this.', inputs: [{ name: 'issue_id', type: 'string', label: 'Issue UUID', required: true }, { name: 'body', type: 'string', label: 'Comment body (markdown)', required: true }], outputs: { comment: 'object' } },
      { key: 'list_teams', name: 'List Teams', description: 'List the Linear teams the user belongs to (used to find the team_id for create_issue)', inputs: [], outputs: { teams: 'array' } },
    ],
    triggers: [],
    inputFields: [],
  },
  {
    key: 'todoist',
    name: 'Todoist',
    description: 'Create and manage Todoist tasks, complete tasks, and list projects',
    category: 'utility',
    logoUrl: '/integrations/todoist.svg',
    isPremium: false,
    authTypes: ['api_key'],
    operations: [
      { key: 'get_task', name: 'Get Task', description: 'Get a single Todoist task by id', inputs: [{ name: 'task_id', type: 'string', label: 'Task ID', required: true }], outputs: { task: 'object' } },
      { key: 'create_task', name: 'Create Task', description: 'Create a Todoist task. Writes data — put a Human Approval step before this.', inputs: [{ name: 'content', type: 'string', label: 'Task text', required: true }, { name: 'project_id', type: 'string', label: 'Project ID' }, { name: 'section_id', type: 'string', label: 'Section ID' }, { name: 'parent_id', type: 'string', label: 'Parent task ID' }, { name: 'priority', type: 'number', label: 'Priority (1-4, 4=highest)' }, { name: 'due_string', type: 'string', label: 'Due date (natural language, e.g. "tomorrow at 3pm")' }, { name: 'due_date', type: 'string', label: 'Due date (YYYY-MM-DD)' }, { name: 'due_datetime', type: 'string', label: 'Due datetime (ISO)' }, { name: 'labels', type: 'array', label: 'Label names' }, { name: 'assignee_id', type: 'string', label: 'Assignee ID' }], outputs: { task: 'object' } },
      { key: 'list_tasks', name: 'List Tasks', description: 'List active Todoist tasks, optionally filtered by project, section, label or filter', inputs: [{ name: 'project_id', type: 'string', label: 'Project ID filter' }, { name: 'section_id', type: 'string', label: 'Section ID filter' }, { name: 'label', type: 'string', label: 'Label filter' }, { name: 'filter', type: 'string', label: 'Filter expression' }], outputs: { tasks: 'array' } },
      { key: 'complete_task', name: 'Complete Task', description: 'Mark a Todoist task as complete. Writes data — put a Human Approval step before this.', inputs: [{ name: 'task_id', type: 'string', label: 'Task ID', required: true }], outputs: { completed: 'boolean' } },
      { key: 'list_projects', name: 'List Projects', description: 'List the user\'s Todoist projects', inputs: [], outputs: { projects: 'array' } },
    ],
    triggers: [],
    inputFields: [],
  },
  {
    key: 'dropbox',
    name: 'Dropbox',
    description: 'Upload files, list folders, get metadata, and create shared links on the customer\'s Dropbox (OAuth2 refresh-token flow)',
    category: 'storage',
    logoUrl: '/integrations/dropbox.svg',
    isPremium: false,
    authTypes: ['oauth2'],
    operations: [
      { key: 'upload_file', name: 'Upload File', description: 'Upload a file to the customer\'s Dropbox. Writes data — put a Human Approval step before this.', inputs: [{ name: 'path', type: 'string', label: 'Destination path (e.g. /FlowPilot/invoice.pdf)', required: true }, { name: 'content', type: 'string', label: 'File content (text or binary)', required: true }], outputs: { file: 'object' } },
      { key: 'list_folder', name: 'List Folder', description: 'List the contents of a Dropbox folder', inputs: [{ name: 'path', type: 'string', label: 'Folder path (empty for root)' }, { name: 'recursive', type: 'boolean', label: 'Recursive' }, { name: 'limit', type: 'number', label: 'Limit (max 2000)' }], outputs: { entries: 'array', has_more: 'boolean' } },
      { key: 'get_file_metadata', name: 'Get File Metadata', description: 'Get metadata for a single Dropbox file or folder', inputs: [{ name: 'path', type: 'string', label: 'File or folder path', required: true }], outputs: { metadata: 'object' } },
      { key: 'create_shared_link', name: 'Create Shared Link', description: 'Create a shared link for a Dropbox file or folder. Writes data — put a Human Approval step before this.', inputs: [{ name: 'path', type: 'string', label: 'File or folder path', required: true }, { name: 'short_url', type: 'boolean', label: 'Short URL' }], outputs: { link: 'object' } },
    ],
    triggers: [],
    inputFields: [{ name: 'clientId', type: 'string', label: 'Dropbox app Client ID', required: true }, { name: 'clientSecret', type: 'string', label: 'Dropbox app Client Secret', required: true }, { name: 'refreshToken', type: 'string', label: 'Refresh token', required: true }],
  },
  {
    key: 'eventbrite',
    name: 'Eventbrite',
    description: 'Read events, list attendees, and create events on the customer\'s Eventbrite account (Bearer private token)',
    category: 'utility',
    logoUrl: '/integrations/eventbrite.svg',
    isPremium: false,
    authTypes: ['api_key'],
    operations: [
      { key: 'get_event', name: 'Get Event', description: 'Get a single Eventbrite event by id', inputs: [{ name: 'event_id', type: 'string', label: 'Event ID', required: true }], outputs: { event: 'object' } },
      { key: 'list_events', name: 'List Events', description: 'List the user\'s Eventbrite events (max 100 per page)', inputs: [{ name: 'page_size', type: 'number', label: 'Page size (max 100)' }, { name: 'status', type: 'string', label: 'Status filter' }, { name: 'order_by', type: 'string', label: 'Order by' }], outputs: { events: 'array' } },
      { key: 'get_attendee', name: 'Get Attendee', description: 'Get a single Eventbrite attendee by id', inputs: [{ name: 'event_id', type: 'string', label: 'Event ID', required: true }, { name: 'attendee_id', type: 'string', label: 'Attendee ID', required: true }], outputs: { attendee: 'object' } },
      { key: 'list_attendees', name: 'List Attendees', description: 'List attendees for an Eventbrite event (max 100 per page)', inputs: [{ name: 'event_id', type: 'string', label: 'Event ID', required: true }, { name: 'page_size', type: 'number', label: 'Page size (max 100)' }, { name: 'status', type: 'string', label: 'Status filter' }], outputs: { attendees: 'array' } },
      { key: 'create_event', name: 'Create Event', description: 'Create an Eventbrite event. Writes data — put a Human Approval step before this.', inputs: [{ name: 'name', type: 'object', label: 'Name object', required: true }, { name: 'start', type: 'object', label: 'Start object', required: true }, { name: 'end', type: 'object', label: 'End object', required: true }, { name: 'currency', type: 'string', label: 'Currency (USD, EUR, etc.)' }], outputs: { event: 'object' } },
    ],
    triggers: [
      { key: 'order_placed', name: 'Order Placed', description: 'On a new Eventbrite ticket order (use a webhook_trigger node pointed at your Eventbrite webhook)', outputs: { event: 'object', attendee: 'object' } },
    ],
    inputFields: [],
  },
  {
    key: 'luma',
    name: 'Luma',
    description: 'Read events and list guests on the customer\'s Luma account (Bearer API key via x-luma-api-key header)',
    category: 'utility',
    logoUrl: '/integrations/luma.svg',
    isPremium: false,
    authTypes: ['api_key'],
    operations: [
      { key: 'get_event', name: 'Get Event', description: 'Get a single Luma event by api_id or slug', inputs: [{ name: 'event_id', type: 'string', label: 'Event API ID or slug', required: true }], outputs: { event: 'object' } },
      { key: 'list_events', name: 'List Events', description: 'List the user\'s Luma events (max 100 per page)', inputs: [{ name: 'limit', type: 'number', label: 'Page size (max 100)' }, { name: 'after', type: 'string', label: 'Pagination cursor' }], outputs: { events: 'array', has_more: 'boolean' } },
      { key: 'list_guests', name: 'List Guests', description: 'List guests for a Luma event (max 100 per page)', inputs: [{ name: 'event_id', type: 'string', label: 'Event API ID', required: true }, { name: 'limit', type: 'number', label: 'Page size (max 100)' }, { name: 'status', type: 'string', label: 'Status filter' }], outputs: { guests: 'array', has_more: 'boolean' } },
      { key: 'get_guest', name: 'Get Guest', description: 'Get a single Luma guest by guest_api_id', inputs: [{ name: 'guest_id', type: 'string', label: 'Guest API ID', required: true }], outputs: { guest: 'object' } },
    ],
    triggers: [],
    inputFields: [],
  },
  {
    key: 'reddit',
    name: 'Reddit',
    description: 'Search Reddit, get subreddit posts, and read posts on the customer\'s account (OAuth2 password grant)',
    category: 'utility',
    logoUrl: '/integrations/reddit.svg',
    isPremium: false,
    authTypes: ['basic_auth'],
    operations: [
      { key: 'search_reddit', name: 'Search Reddit', description: 'Search Reddit for posts matching a query', inputs: [{ name: 'query', type: 'string', label: 'Search query', required: true }, { name: 'limit', type: 'number', label: 'Page size (max 100)' }, { name: 'sort', type: 'string', label: 'Sort (relevance, hot, top, new, comments)' }, { name: 'time', type: 'string', label: 'Time window (hour, day, week, month, year, all)' }], outputs: { posts: 'array' } },
      { key: 'get_subreddit_posts', name: 'Get Subreddit Posts', description: 'List posts from a specific subreddit', inputs: [{ name: 'subreddit', type: 'string', label: 'Subreddit name', required: true }, { name: 'limit', type: 'number', label: 'Page size (max 100)' }, { name: 'sort', type: 'string', label: 'Sort (hot, new, top, rising)' }], outputs: { posts: 'array' } },
      { key: 'get_post', name: 'Get Post', description: 'Get a single Reddit post by id', inputs: [{ name: 'post_id', type: 'string', label: 'Post ID', required: true }], outputs: { post: 'object' } },
    ],
    triggers: [],
    inputFields: [{ name: 'clientId', type: 'string', label: 'Reddit app Client ID', required: true, description: 'Create a personal-use script at reddit.com/prefs/apps' }, { name: 'clientSecret', type: 'string', label: 'Reddit app Client Secret', required: true }],
  },
  {
    key: 'x',
    name: 'X (Twitter)',
    description: 'Post tweets, search recent tweets, and get tweet/user info on the customer\'s X account (Bearer access token)',
    category: 'utility',
    logoUrl: '/integrations/x.svg',
    isPremium: false,
    authTypes: ['bearer_token', 'oauth2'],
    operations: [
      { key: 'post_tweet', name: 'Post Tweet', description: 'Post a tweet. Writes data — put a Human Approval step before this.', inputs: [{ name: 'text', type: 'string', label: 'Tweet text', required: true }], outputs: { tweet: 'object' } },
      { key: 'search_recent', name: 'Search Recent Tweets', description: 'Search recent tweets (last 7 days) for a query', inputs: [{ name: 'query', type: 'string', label: 'Search query', required: true }, { name: 'max_results', type: 'number', label: 'Max results (10-100)' }], outputs: { tweets: 'array', meta: 'object' } },
      { key: 'get_tweet', name: 'Get Tweet', description: 'Get a single tweet by id', inputs: [{ name: 'tweet_id', type: 'string', label: 'Tweet ID', required: true }], outputs: { tweet: 'object' } },
      { key: 'get_user', name: 'Get User', description: 'Get a single X user by username', inputs: [{ name: 'username', type: 'string', label: 'Username', required: true }], outputs: { user: 'object' } },
    ],
    triggers: [],
    inputFields: [],
  },
  {
    key: 'linkedin',
    name: 'LinkedIn',
    description: 'Post shares to the user\'s LinkedIn feed and read profile/posts (Bearer OAuth2 access token)',
    category: 'utility',
    logoUrl: '/integrations/linkedin.svg',
    isPremium: false,
    authTypes: ['bearer_token', 'oauth2'],
    operations: [
      { key: 'post_share', name: 'Post Share', description: 'Post a text share to the user\'s LinkedIn feed. Writes data — put a Human Approval step before this.', inputs: [{ name: 'author_urn', type: 'string', label: 'Author URN (urn:li:person:XXXX)', required: true }, { name: 'text', type: 'string', label: 'Share text', required: true }], outputs: { share: 'object' } },
      { key: 'get_user', name: 'Get User Profile', description: 'Get the LinkedIn profile for the access token holder', inputs: [], outputs: { user: 'object' } },
      { key: 'get_user_posts', name: 'Get User Posts', description: 'List recent posts by the user (max 100 per page)', inputs: [{ name: 'author_urn', type: 'string', label: 'Author URN', required: true }, { name: 'count', type: 'number', label: 'Count (max 100)' }], outputs: { posts: 'array' } },
    ],
    triggers: [],
    inputFields: [{ name: 'author_urn', type: 'string', label: 'Author URN (urn:li:person:XXXX)' }],
  },
  {
    key: 'instagram',
    name: 'Instagram',
    description: 'Read Instagram Business Account media and comments via the Meta Graph API (Bearer access token + instagram_account_id)',
    category: 'utility',
    logoUrl: '/integrations/instagram.svg',
    isPremium: false,
    authTypes: ['bearer_token', 'api_key'],
    operations: [
      { key: 'get_user', name: 'Get User', description: 'Get the Instagram Business Account profile', inputs: [], outputs: { user: 'object' } },
      { key: 'list_media', name: 'List Media', description: 'List recent media for the Instagram Business Account (max 100 per page)', inputs: [{ name: 'limit', type: 'number', label: 'Page size (max 100)' }], outputs: { media: 'array' } },
      { key: 'get_media', name: 'Get Media', description: 'Get a single Instagram media item by id', inputs: [{ name: 'media_id', type: 'string', label: 'Media ID', required: true }], outputs: { media: 'object' } },
      { key: 'get_comments', name: 'Get Comments', description: 'List comments on an Instagram media item (max 100 per page)', inputs: [{ name: 'media_id', type: 'string', label: 'Media ID', required: true }, { name: 'limit', type: 'number', label: 'Page size (max 100)' }], outputs: { comments: 'array' } },
    ],
    triggers: [],
    inputFields: [{ name: 'instagram_account_id', type: 'string', label: 'Instagram Business Account ID', required: true }],
  },
  {
    key: 'facebook_lead_ads',
    name: 'Facebook Lead Ads',
    description: 'Read Facebook lead-gen forms and leads via the Meta Graph API (Bearer access token + Page id)',
    category: 'utility',
    logoUrl: '/integrations/facebook-lead-ads.svg',
    isPremium: false,
    authTypes: ['bearer_token', 'api_key'],
    operations: [
      { key: 'get_lead', name: 'Get Lead', description: 'Get a single Facebook lead by id (includes the form answers)', inputs: [{ name: 'lead_id', type: 'string', label: 'Lead ID', required: true }], outputs: { lead: 'object' } },
      { key: 'list_leads', name: 'List Leads', description: 'List leads for a Facebook lead-gen form (max 100 per page)', inputs: [{ name: 'form_id', type: 'string', label: 'Lead-gen Form ID', required: true }, { name: 'limit', type: 'number', label: 'Page size (max 100)' }], outputs: { leads: 'array' } },
      { key: 'get_leadgen_form', name: 'Get Lead-Gen Form', description: 'Get a single Facebook lead-gen form by id', inputs: [{ name: 'form_id', type: 'string', label: 'Form ID', required: true }], outputs: { form: 'object' } },
      { key: 'list_leadgen_forms', name: 'List Lead-Gen Forms', description: 'List lead-gen forms for a Facebook Page (max 100 per page)', inputs: [{ name: 'page_id', type: 'string', label: 'Page ID', required: true }, { name: 'limit', type: 'number', label: 'Page size (max 100)' }], outputs: { forms: 'array' } },
    ],
    triggers: [],
    inputFields: [{ name: 'page_id', type: 'string', label: 'Facebook Page ID' }],
  },
  {
    key: 'youtube',
    name: 'YouTube',
    description: 'Search YouTube videos, get video/channel info, and list your videos (reuses Google OAuth2 credential)',
    category: 'utility',
    logoUrl: '/integrations/youtube.svg',
    isPremium: false,
    authTypes: ['oauth2'],
    operations: [
      { key: 'search_videos', name: 'Search Videos', description: 'Search YouTube for videos matching a query (max 50 per page)', inputs: [{ name: 'query', type: 'string', label: 'Search query', required: true }, { name: 'max_results', type: 'number', label: 'Max results (max 50)' }], outputs: { videos: 'array' } },
      { key: 'get_video', name: 'Get Video', description: 'Get a single YouTube video by id', inputs: [{ name: 'video_id', type: 'string', label: 'Video ID', required: true }], outputs: { video: 'object' } },
      { key: 'get_channel', name: 'Get Channel', description: 'Get a YouTube channel by id', inputs: [{ name: 'channel_id', type: 'string', label: 'Channel ID', required: true }], outputs: { channel: 'object' } },
      { key: 'list_my_videos', name: 'List My Videos', description: 'List videos owned by the authenticated user (max 50 per page)', inputs: [{ name: 'max_results', type: 'number', label: 'Max results (max 50)' }], outputs: { videos: 'array' } },
    ],
    triggers: [],
    inputFields: [],
  },
  {
    key: 'tiktok',
    name: 'TikTok',
    description: 'List TikTok videos, get video info, and get user info via the TikTok Business API (Bearer access token + open_id)',
    category: 'utility',
    logoUrl: '/integrations/tiktok.svg',
    isPremium: false,
    authTypes: ['bearer_token', 'oauth2'],
    operations: [
      { key: 'list_videos', name: 'List Videos', description: 'List the user\'s TikTok videos (max 50 per page)', inputs: [{ name: 'max_count', type: 'number', label: 'Page size (max 50)' }], outputs: { videos: 'array', has_more: 'boolean', cursor: 'string' } },
      { key: 'get_video', name: 'Get Video', description: 'Get a single TikTok video by id', inputs: [{ name: 'video_id', type: 'string', label: 'Video ID', required: true }], outputs: { video: 'object' } },
      { key: 'get_user_info', name: 'Get User Info', description: 'Get the TikTok user info for the access token holder', inputs: [], outputs: { user: 'object' } },
    ],
    triggers: [],
    inputFields: [{ name: 'open_id', type: 'string', label: 'TikTok user open_id', required: true }],
  },
  {
    key: 'mailchimp',
    name: 'Mailchimp',
    description: 'Manage Mailchimp audiences, campaigns, and subscribers',
    category: 'marketing',
    logoUrl: '/integrations/mailchimp.svg',
    isPremium: false,
    authTypes: ['api_key'],
    operations: [
      { key: 'list_lists', name: 'List Audiences', description: 'List all Mailchimp audiences (mailing lists)', inputs: [{ name: 'count', type: 'number', label: 'Count (max 100)' }], outputs: { lists: 'array' } },
      { key: 'add_member', name: 'Add Member to List', description: 'Add a subscriber to a Mailchimp audience. Writes data — put a Human Approval step before this.', inputs: [{ name: 'list_id', type: 'string', label: 'List ID', required: true }, { name: 'email_address', type: 'string', label: 'Email address', required: true }, { name: 'status', type: 'string', label: 'Status (subscribed, pending, unsubscribed)' }, { name: 'merge_fields', type: 'object', label: 'Merge fields (JSON)' }, { name: 'tags', type: 'array', label: 'Tags' }], outputs: { member: 'object' } },
      { key: 'list_campaigns', name: 'List Campaigns', description: 'List recent Mailchimp campaigns', inputs: [{ name: 'count', type: 'number', label: 'Count (max 100)' }], outputs: { campaigns: 'array' } },
      { key: 'create_campaign', name: 'Create Campaign', description: 'Create a new Mailchimp campaign. Writes data — put a Human Approval step before this.', inputs: [{ name: 'list_id', type: 'string', label: 'List ID', required: true }, { name: 'type', type: 'string', label: 'Campaign type (regular, plaintext, etc.)' }, { name: 'settings', type: 'object', label: 'Campaign settings (JSON)' }], outputs: { campaign: 'object' } },
    ],
    triggers: [],
    inputFields: [{ name: 'dc', type: 'string', label: 'Data center (e.g. us21)', required: true, description: 'The suffix of your Mailchimp API key' }],
  },
  {
    key: 'asana',
    name: 'Asana',
    description: 'Manage Asana projects, tasks, and completions',
    category: 'productivity',
    logoUrl: '/integrations/asana.svg',
    isPremium: false,
    authTypes: ['api_key'],
    operations: [
      { key: 'list_projects', name: 'List Projects', description: 'List projects in a workspace', inputs: [{ name: 'workspace_gid', type: 'string', label: 'Workspace GID', required: true }, { name: 'limit', type: 'number', label: 'Page size (max 100)' }], outputs: { projects: 'array' } },
      { key: 'list_tasks', name: 'List Tasks', description: 'List tasks in a project', inputs: [{ name: 'project_gid', type: 'string', label: 'Project GID', required: true }, { name: 'limit', type: 'number', label: 'Page size (max 100)' }], outputs: { tasks: 'array' } },
      { key: 'create_task', name: 'Create Task', description: 'Create a task in a project. Writes data — put a Human Approval step before this.', inputs: [{ name: 'workspace_gid', type: 'string', label: 'Workspace GID', required: true }, { name: 'name', type: 'string', label: 'Task name', required: true }, { name: 'assignee', type: 'string', label: 'Assignee GID' }, { name: 'due_on', type: 'string', label: 'Due date (YYYY-MM-DD)' }, { name: 'notes', type: 'string', label: 'Notes' }, { name: 'projects', type: 'array', label: 'Project GIDs' }], outputs: { task: 'object' } },
      { key: 'complete_task', name: 'Complete Task', description: 'Mark a task as complete. Writes data — put a Human Approval step before this.', inputs: [{ name: 'task_gid', type: 'string', label: 'Task GID', required: true }], outputs: { task: 'object' } },
    ],
    triggers: [],
    inputFields: [{ name: 'workspace_gid', type: 'string', label: 'Default Asana workspace GID' }],
  },
  {
    key: 'trello',
    name: 'Trello',
    description: 'Manage Trello boards, lists, and cards',
    category: 'productivity',
    logoUrl: '/integrations/trello.svg',
    isPremium: false,
    authTypes: ['api_key'],
    operations: [
      { key: 'list_boards', name: 'List Boards', description: 'List the user\'s Trello boards', inputs: [], outputs: { boards: 'array' } },
      { key: 'list_cards', name: 'List Cards on a Board', description: 'List cards on a Trello board', inputs: [{ name: 'board_id', type: 'string', label: 'Board ID', required: true }], outputs: { cards: 'array' } },
      { key: 'create_card', name: 'Create Card', description: 'Create a card on a Trello list. Writes data — put a Human Approval step before this.', inputs: [{ name: 'idList', type: 'string', label: 'List ID', required: true }, { name: 'name', type: 'string', label: 'Card name', required: true }, { name: 'desc', type: 'string', label: 'Description' }], outputs: { card: 'object' } },
      { key: 'update_card', name: 'Update Card', description: 'Update a Trello card (e.g. move to a different list). Writes data — put a Human Approval step before this.', inputs: [{ name: 'card_id', type: 'string', label: 'Card ID', required: true }, { name: 'name', type: 'string', label: 'New name' }, { name: 'desc', type: 'string', label: 'New description' }, { name: 'idList', type: 'string', label: 'New list ID (to move the card)' }, { name: 'closed', type: 'boolean', label: 'Archive the card' }], outputs: { card: 'object' } },
    ],
    triggers: [],
    inputFields: [],
  },
  {
    key: 'clickup',
    name: 'ClickUp',
    description: 'Manage ClickUp spaces, tasks, and statuses',
    category: 'productivity',
    logoUrl: '/integrations/clickup.svg',
    isPremium: false,
    authTypes: ['api_key'],
    operations: [
      { key: 'list_spaces', name: 'List Spaces', description: 'List spaces in a ClickUp team', inputs: [{ name: 'team_id', type: 'string', label: 'Team ID', required: true }], outputs: { spaces: 'array' } },
      { key: 'list_tasks', name: 'List Tasks', description: 'List tasks in a ClickUp list', inputs: [{ name: 'list_id', type: 'string', label: 'List ID', required: true }], outputs: { tasks: 'array' } },
      { key: 'create_task', name: 'Create Task', description: 'Create a task in a ClickUp list. Writes data — put a Human Approval step before this.', inputs: [{ name: 'list_id', type: 'string', label: 'List ID', required: true }, { name: 'name', type: 'string', label: 'Task name', required: true }, { name: 'description', type: 'string', label: 'Description' }, { name: 'assignee', type: 'number', label: 'Assignee ID' }, { name: 'due_date', type: 'string', label: 'Due date (timestamp)' }, { name: 'priority', type: 'number', label: 'Priority (1=low, 2=normal, 3=high, 4=urgent)' }], outputs: { task: 'object' } },
      { key: 'update_task', name: 'Update Task', description: 'Update a ClickUp task (e.g. change status). Writes data — put a Human Approval step before this.', inputs: [{ name: 'task_id', type: 'string', label: 'Task ID', required: true }, { name: 'name', type: 'string', label: 'New name' }, { name: 'description', type: 'string', label: 'New description' }, { name: 'status', type: 'string', label: 'New status' }, { name: 'due_date', type: 'string', label: 'New due date' }], outputs: { task: 'object' } },
    ],
    triggers: [],
    inputFields: [],
  },
  {
    key: 'klaviyo',
    name: 'Klaviyo',
    description: 'Manage Klaviyo profiles, lists, and event tracking',
    category: 'marketing',
    logoUrl: '/integrations/klaviyo.svg',
    isPremium: false,
    authTypes: ['api_key'],
    operations: [
      { key: 'list_profiles', name: 'List Profiles', description: 'List profiles (contacts) in Klaviyo', inputs: [{ name: 'count', type: 'number', label: 'Count (max 100)' }], outputs: { profiles: 'array' } },
      { key: 'create_profile', name: 'Create Profile', description: 'Add a new profile (contact) to Klaviyo. Writes data — put a Human Approval step before this.', inputs: [{ name: 'email', type: 'string', label: 'Email address', required: true }, { name: 'first_name', type: 'string', label: 'First name' }, { name: 'last_name', type: 'string', label: 'Last name' }, { name: 'phone_number', type: 'string', label: 'Phone number' }, { name: 'list_id', type: 'string', label: 'List ID (optional — adds to this list)' }], outputs: { profile: 'object' } },
      { key: 'list_lists', name: 'List Lists', description: 'List Klaviyo lists (segments)', inputs: [], outputs: { lists: 'array' } },
      { key: 'send_event', name: 'Send Event (Track)', description: 'Track a custom event for a profile. Writes data — put a Human Approval step before this.', inputs: [{ name: 'event_name', type: 'string', label: 'Event name', required: true }, { name: 'email', type: 'string', label: 'Profile email', required: true }, { name: 'properties', type: 'object', label: 'Event properties (JSON)' }, { name: 'value', type: 'number', label: 'Event value' }], outputs: { event: 'object' } },
    ],
    triggers: [],
    inputFields: [],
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
