import type { IntegrationCategory } from '@/lib/types'
import { isLiveVerified, liveVerificationFor } from './connector-live-verification'
import { listConnectors as listRuntimeConnectors, listOperations as listRuntimeOperations } from './connectors/registry'
import { getOAuthProvider } from './connectors/oauth-providers'
import { appLogoFor } from '@/lib/app-logos'
import { APP_LOGO_FILES } from '@/lib/app-logo-files'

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
  /** Newer connectors accept a JSON object because their runtime owns the input contract. */
  runtimeInputMode?: 'payload'
  /** Heading the operation picker lists it under (for apps with many operations). */
  group?: string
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
  /** True when the platform has OAuth client credentials configured for this provider. */
  oauthManaged?: boolean
  /** True when the server actually has this provider's client ID and secret set. */
  oauthConfigured?: boolean
  /** True when users can safely supply their own OAuth app credentials and refresh token. */
  supportsManualOAuth?: boolean
  /** True only when this app has been run against the real provider (see connector-live-verification.ts). */
  liveVerified?: boolean
  /** The operations that were actually run for real. Empty unless liveVerified. */
  liveVerifiedOperations?: string[]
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
      { key: 'send_message', name: 'Send Message', description: 'Send a message to a channel', inputs: [{ name: 'channel', type: 'string', label: 'Channel', required: true }, { name: 'text', type: 'string', label: 'Message Text', required: true }, { name: 'thread_ts', type: 'string', label: 'Reply in thread (parent message timestamp)' }, { name: 'reply_broadcast', type: 'boolean', label: 'Also send to the channel' }], outputs: { messageId: 'string', ts: 'string' } },
      { key: 'update_message', name: 'Update Message', description: 'Update an existing message', inputs: [{ name: 'channel', type: 'string', label: 'Channel', required: true }, { name: 'ts', type: 'string', label: 'Message Timestamp', required: true }, { name: 'text', type: 'string', label: 'New Text', required: true }], outputs: { messageId: 'string' } },
      { key: 'list_channels', name: 'List Channels', description: 'List channels and continue through result pages using nextCursor', inputs: [{ name: 'limit', type: 'number', label: 'Limit (max 200)' }, { name: 'types', type: 'string', label: 'Comma-separated channel types (public_channel, private_channel, mpim, im)' }, { name: 'cursor', type: 'string', label: 'Page cursor from the previous response' }], outputs: { channels: 'array', hasMore: 'boolean', nextCursor: 'string' } },
      { key: 'delete_message', name: 'Delete Message', description: 'Delete a message the bot posted', inputs: [{ name: 'channel', type: 'string', label: 'Channel ID', required: true }, { name: 'ts', type: 'string', label: 'Message Timestamp', required: true }], outputs: { channelId: 'string', messageId: 'string', deleted: 'boolean' } },
      { key: 'add_reaction', name: 'Add Reaction', description: 'Add an emoji reaction to a message', inputs: [{ name: 'channel', type: 'string', label: 'Channel ID', required: true }, { name: 'ts', type: 'string', label: 'Message Timestamp', required: true }, { name: 'name', type: 'string', label: 'Emoji name (without colons)', required: true }], outputs: { channelId: 'string', messageId: 'string', reaction: 'string', added: 'boolean' } },
      { key: 'get_channel_history', name: 'Get Channel History', description: 'Read recent messages from a channel the bot is in', inputs: [{ name: 'channel', type: 'string', label: 'Channel ID', required: true }, { name: 'limit', type: 'number', label: 'Limit (max 200)' }, { name: 'oldest', type: 'string', label: 'Only after this timestamp' }, { name: 'latest', type: 'string', label: 'Only before this timestamp' }, { name: 'cursor', type: 'string', label: 'Page cursor' }], outputs: { messages: 'array', hasMore: 'boolean', nextCursor: 'string' } },
      { key: 'list_users', name: 'List Users', description: 'List members of the workspace', inputs: [{ name: 'limit', type: 'number', label: 'Limit (max 200)' }, { name: 'cursor', type: 'string', label: 'Page cursor' }], outputs: { users: 'array', hasMore: 'boolean', nextCursor: 'string' } },
      { key: 'find_user_by_email', name: 'Find User by Email', description: 'Look up a workspace member by email address', inputs: [{ name: 'email', type: 'string', label: 'Email', required: true }], outputs: { user: 'object', found: 'boolean' } },
    ],
    triggers: [
      { key: 'new_message', name: 'New Message', description: 'Triggered when a new message is posted in the watched channel (bot invited, history scope granted)', outputs: { id: 'string', ts: 'string', text: 'string', user: 'string', botId: 'string', channel: 'string', threadTs: 'string', subtype: 'string', fileCount: 'number' } },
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
      { key: 'transcribe_audio', name: 'Transcribe Audio (Whisper)', description: 'Transcribe an audio file to text using OpenAI Whisper', inputs: [{ name: 'audio_url', type: 'string', label: 'Audio URL (public)' }, { name: 'audio_base64', type: 'string', label: 'Audio (base64)' }, { name: 'model', type: 'string', label: 'Model' }, { name: 'language', type: 'string', label: 'Language (ISO code)' }, { name: 'prompt', type: 'string', label: 'Prompt' }, { name: 'mime_type', type: 'string', label: 'MIME type (base64 mode)' }], outputs: { text: 'string' } },
      { key: 'analyze_image', name: 'Analyze Image (Vision)', description: 'Analyze an image with a prompt using OpenAI Vision', inputs: [{ name: 'image_url', type: 'string', label: 'Image URL (public)' }, { name: 'image_base64', type: 'string', label: 'Image (base64)' }, { name: 'prompt', type: 'string', label: 'Prompt', required: true }, { name: 'model', type: 'string', label: 'Model' }, { name: 'max_tokens', type: 'number', label: 'Max Tokens' }, { name: 'mime_type', type: 'string', label: 'MIME type (base64 mode)' }], outputs: { text: 'string' } },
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
      { key: 'get_message', name: 'Get Message', description: 'Read one email in full', inputs: [{ name: 'message_id', type: 'string', label: 'Message ID', required: true }], outputs: { id: 'string', threadId: 'string', from: 'string', to: 'string', subject: 'string', date: 'string', text: 'string', attachments: 'array' } },
      { key: 'reply_to_message', name: 'Reply to Message', description: 'Reply in the same thread', inputs: [{ name: 'message_id', type: 'string', label: 'Message ID to reply to', required: true }, { name: 'body', type: 'string', label: 'Body', required: true }, { name: 'reply_all', type: 'boolean', label: 'Reply to everyone' }, { name: 'bcc', type: 'string', label: 'Bcc' }], outputs: { messageId: 'string', threadId: 'string', sent: 'boolean' } },
      { key: 'create_draft', name: 'Create Draft', description: 'Save an email as a draft without sending it', inputs: [{ name: 'to', type: 'string', label: 'To', required: true }, { name: 'cc', type: 'string', label: 'Cc' }, { name: 'bcc', type: 'string', label: 'Bcc' }, { name: 'subject', type: 'string', label: 'Subject', required: true }, { name: 'body', type: 'string', label: 'Body', required: true }, { name: 'thread_id', type: 'string', label: 'Thread ID' }], outputs: { draftId: 'string', messageId: 'string', created: 'boolean' } },
      { key: 'modify_labels', name: 'Modify Labels', description: 'Add or remove labels on an email', inputs: [{ name: 'message_id', type: 'string', label: 'Message ID', required: true }, { name: 'add_label_ids', type: 'array', label: 'Labels to add' }, { name: 'remove_label_ids', type: 'array', label: 'Labels to remove (UNREAD marks it read)' }], outputs: { messageId: 'string', labelIds: 'array', modified: 'boolean' } },
      { key: 'list_labels', name: 'List Labels', description: 'List mailbox labels and their IDs', inputs: [], outputs: { labels: 'array', count: 'number' } },
    ],
    triggers: [
      { key: 'new_email', name: 'New Email', description: 'Triggered on new email', outputs: { id: 'string', threadId: 'string', subject: 'string', from: 'string', to: 'string', snippet: 'string', date: 'string', labels: 'array' } },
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
      { key: 'list_records', name: 'List Records', description: 'List records from a table with optional filtering, multi-field sorting, and pagination', inputs: [{ name: 'base_id', type: 'string', label: 'Base ID', required: true }, { name: 'table', type: 'string', label: 'Table', required: true }, { name: 'filter', type: 'string', label: 'Filter formula' }, { name: 'sort', type: 'array', label: 'Sort fields (field and optional asc/desc direction)' }, { name: 'max_records', type: 'number', label: 'Maximum records' }, { name: 'offset', type: 'string', label: 'Pagination offset' }], outputs: { records: 'array', offset: 'string' } },
      { key: 'create_record', name: 'Create Record', description: 'Create record. Writes data — put a Human Approval step before this.', inputs: [{ name: 'base_id', type: 'string', label: 'Base ID', required: true }, { name: 'table', type: 'string', label: 'Table', required: true }, { name: 'fields', type: 'object', label: 'Fields', required: true }], outputs: { record: 'object' } },
      { key: 'update_record', name: 'Update Record', description: 'Update an existing record. Writes data — put a Human Approval step before this.', inputs: [{ name: 'base_id', type: 'string', label: 'Base ID', required: true }, { name: 'table', type: 'string', label: 'Table', required: true }, { name: 'record_id', type: 'string', label: 'Record ID', required: true }, { name: 'fields', type: 'object', label: 'Fields', required: true }], outputs: { record: 'object' } },
      { key: 'delete_record', name: 'Delete Record', description: 'Delete a record. Writes data — put a Human Approval step before this.', inputs: [{ name: 'base_id', type: 'string', label: 'Base ID', required: true }, { name: 'table', type: 'string', label: 'Table', required: true }, { name: 'record_id', type: 'string', label: 'Record ID', required: true }], outputs: { deleted: 'boolean', id: 'string' } },
    ],
    triggers: [
      { key: 'new_record', name: 'New Record', description: 'Checks the table for new records every few minutes and starts the workflow once per record', outputs: { id: 'string', createdTime: 'string', fields: 'object' } },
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
      { key: 'create_charge', name: 'Create Charge (Legacy)', description: 'Legacy Stripe Charges API (deprecated by Stripe; prefer Create Payment Intent). Provide a customer with a default payment source or a source token.', inputs: [{ name: 'amount', type: 'number', label: 'Amount (minor currency unit)', required: true }, { name: 'currency', type: 'string', label: 'Currency (3-letter ISO code)', required: true }, { name: 'customer_id', type: 'string', label: 'Customer ID' }, { name: 'source', type: 'string', label: 'Payment source token or source ID' }], outputs: { chargeId: 'string', status: 'string' } },
      { key: 'list_customers', name: 'List Customers', description: 'List customers', inputs: [{ name: 'limit', type: 'number', label: 'Limit' }], outputs: { customers: 'array' } },
      { key: 'create_customer', name: 'Create Customer', description: 'Create a new customer. Writes data — put a Human Approval step before this.', inputs: [{ name: 'email', type: 'string', label: 'Email' }, { name: 'name', type: 'string', label: 'Name' }, { name: 'description', type: 'string', label: 'Description' }, { name: 'metadata', type: 'object', label: 'Metadata' }], outputs: { customer: 'object' } },
      { key: 'create_payment_intent', name: 'Create Payment Intent', description: 'Create a payment intent for checkout. Writes data — put a Human Approval step before this.', inputs: [{ name: 'amount', type: 'number', label: 'Amount (cents)', required: true }, { name: 'currency', type: 'string', label: 'Currency' }, { name: 'customer_id', type: 'string', label: 'Customer ID' }, { name: 'payment_method_types', type: 'array', label: 'Payment method types' }, { name: 'metadata', type: 'object', label: 'Metadata' }], outputs: { paymentIntent: 'object' } },
    ],
    triggers: [
      { key: 'new_transaction', name: 'New Payment', description: 'Checks for successful payments every few minutes and starts the workflow once per payment', outputs: { id: 'string', amount: 'number', amountDecimal: 'string', currency: 'string', email: 'string', customerId: 'string', paidAt: 'string' } },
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
      { key: 'update_deal', name: 'Update Deal', description: 'Update deal. Writes data — put a Human Approval step before this.', inputs: [{ name: 'deal_id', type: 'string', label: 'Deal ID', required: true }, { name: 'properties', type: 'object', label: 'Properties', required: true }], outputs: { deal: 'object' } },
      { key: 'get_contact', name: 'Get Contact', description: 'Retrieve a contact by ID or email', inputs: [{ name: 'contact_id', type: 'string', label: 'Contact ID' }, { name: 'email', type: 'string', label: 'Email' }], outputs: { contact: 'object' } },
      { key: 'list_deals', name: 'List Deals', description: 'List deals with optional filters', inputs: [{ name: 'limit', type: 'number', label: 'Limit (max 100)' }, { name: 'after', type: 'string', label: 'Pagination cursor' }, { name: 'properties', type: 'array', label: 'Properties to include' }], outputs: { deals: 'array' } },
    ],
    triggers: [
      { key: 'new_contact', name: 'New Contact', description: 'Checks for new contacts every few minutes and starts the workflow once per contact', outputs: { id: 'string', email: 'string', firstName: 'string', lastName: 'string', company: 'string', createdAt: 'string' } },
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
      { key: 'read_rows', name: 'Read Rows', description: 'Read rows', inputs: [{ name: 'spreadsheet_id', type: 'string', label: 'Spreadsheet ID', required: true }, { name: 'range', type: 'string', label: 'Range', required: true }, { name: 'major_dimension', type: 'select', label: 'Major dimension', options: ['ROWS', 'COLUMNS'] }], outputs: { rows: 'array' } },
      { key: 'append_row', name: 'Append Row', description: 'Append row. Writes data — put a Human Approval step before this.', inputs: [{ name: 'spreadsheet_id', type: 'string', label: 'Spreadsheet ID', required: true }, { name: 'range', type: 'string', label: 'Range', required: true }, { name: 'values', type: 'array', label: 'Values (two-dimensional)', required: true }, { name: 'insert_data_option', type: 'select', label: 'Insert behavior', options: ['INSERT_ROWS', 'OVERWRITE'] }], outputs: { updatedRange: 'string' } },
      { key: 'update_cells', name: 'Update Cells', description: 'Update values in a range. Writes data — put a Human Approval step before this.', inputs: [{ name: 'spreadsheet_id', type: 'string', label: 'Spreadsheet ID', required: true }, { name: 'range', type: 'string', label: 'Range', required: true }, { name: 'values', type: 'array', label: 'Values', required: true }], outputs: { updatedCells: 'number', updatedRange: 'string' } },
      { key: 'get_sheet_info', name: 'Get Sheet Info', description: 'Get spreadsheet metadata and sheet names', inputs: [{ name: 'spreadsheet_id', type: 'string', label: 'Spreadsheet ID', required: true }], outputs: { properties: 'object', sheets: 'array' } },
    ],
    triggers: [
      { key: 'row_updated', name: 'Row Updated', description: 'On row update', outputs: { row: 'object', range: 'string' } },
      { key: 'new_row', name: 'New Row', description: 'Triggered when a new row is appended to the watched spreadsheet (event-trigger node)', outputs: { values: 'array' } },
    ],
    inputFields: [{ name: 'spreadsheet_id', type: 'string', label: 'Spreadsheet ID', required: true }],
  },
  {
    key: 'google_calendar',
    name: 'Google Calendar',
    description: 'Create, read, update and delete calendar events, check free/busy time, and trigger on new or changed events',
    category: 'communication',
    logoUrl: '/integrations/google-calendar.svg',
    isPremium: false,
    authTypes: ['oauth2'],
    operations: [
      { key: 'create_event', name: 'Create Event', description: 'Create an event', inputs: [{ name: 'summary', type: 'string', label: 'Title', required: true }, { name: 'start', type: 'string', label: 'Start (ISO 8601 with offset)', required: true }, { name: 'end', type: 'string', label: 'End (ISO 8601 with offset)', required: true }, { name: 'attendees', type: 'array', label: 'Attendee emails' }], outputs: { eventId: 'string', url: 'string' } },
      { key: 'list_events', name: 'List Events', description: 'List events on a calendar', inputs: [{ name: 'calendar_id', type: 'string', label: 'Calendar ID (default primary)' }, { name: 'time_min', type: 'string', label: 'From (ISO 8601 with offset)' }, { name: 'time_max', type: 'string', label: 'Until (ISO 8601 with offset)' }, { name: 'query', type: 'string', label: 'Search text' }, { name: 'max_results', type: 'number', label: 'Max results (up to 250)' }, { name: 'page_token', type: 'string', label: 'Page token' }], outputs: { events: 'array', hasMore: 'boolean', nextPageToken: 'string' } },
      { key: 'get_event', name: 'Get Event', description: 'Read one event by its ID', inputs: [{ name: 'calendar_id', type: 'string', label: 'Calendar ID (default primary)' }, { name: 'event_id', type: 'string', label: 'Event ID', required: true }], outputs: { id: 'string', summary: 'string', start: 'string', end: 'string', attendees: 'array', url: 'string' } },
      { key: 'update_event', name: 'Update Event', description: 'Change fields of an existing event', inputs: [{ name: 'calendar_id', type: 'string', label: 'Calendar ID (default primary)' }, { name: 'event_id', type: 'string', label: 'Event ID', required: true }, { name: 'summary', type: 'string', label: 'Title' }, { name: 'start', type: 'string', label: 'Start (ISO 8601 with offset)' }, { name: 'end', type: 'string', label: 'End (ISO 8601 with offset)' }, { name: 'description', type: 'string', label: 'Description' }, { name: 'location', type: 'string', label: 'Location' }, { name: 'attendees', type: 'array', label: 'Attendee emails (replaces the guest list)' }], outputs: { id: 'string', url: 'string', updatedFields: 'array' } },
      { key: 'delete_event', name: 'Delete Event', description: 'Delete an event', inputs: [{ name: 'calendar_id', type: 'string', label: 'Calendar ID (default primary)' }, { name: 'event_id', type: 'string', label: 'Event ID', required: true }], outputs: { eventId: 'string', deleted: 'boolean' } },
      { key: 'free_busy', name: 'Check Free/Busy', description: 'Busy time ranges of one or more calendars', inputs: [{ name: 'time_min', type: 'string', label: 'From (ISO 8601 with offset)', required: true }, { name: 'time_max', type: 'string', label: 'Until (ISO 8601 with offset)', required: true }, { name: 'calendar_ids', type: 'array', label: 'Calendar IDs (default primary)' }], outputs: { calendars: 'array', isFree: 'boolean' } },
    ],
    triggers: [
      { key: 'new_event', name: 'New or Updated Event', description: 'Triggered when an event is created or changed on the watched calendar', outputs: { id: 'string', summary: 'string', start: 'string', end: 'string', status: 'string', isNew: 'boolean', cancelled: 'boolean', attendees: 'array', url: 'string' } },
    ],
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
      { key: 'create_ticket', name: 'Create Ticket', description: 'Open a new ticket', inputs: [{ name: 'subdomain', type: 'string', label: 'Subdomain', required: true }, { name: 'subject', type: 'string', label: 'Subject', required: true }, { name: 'description', type: 'string', label: 'Description', required: true }, { name: 'requester_email', type: 'string', label: 'Requester email' }, { name: 'requester_name', type: 'string', label: 'Requester name' }, { name: 'priority', type: 'string', label: 'Priority (low, normal, high, urgent)' }, { name: 'type', type: 'string', label: 'Type (problem, incident, question, task)' }, { name: 'tags', type: 'array', label: 'Tags' }, { name: 'external_id', type: 'string', label: 'External ID' }], outputs: { id: 'number', url: 'string', status: 'string', created: 'boolean' } },
      { key: 'search_tickets', name: 'Search Tickets', description: 'Search tickets with Zendesk search syntax', inputs: [{ name: 'subdomain', type: 'string', label: 'Subdomain', required: true }, { name: 'query', type: 'string', label: 'Search query', required: true }, { name: 'max_results', type: 'number', label: 'Max results (up to 100)' }, { name: 'page', type: 'number', label: 'Page (1 to 10)' }], outputs: { tickets: 'array', count: 'number', hasMore: 'boolean', nextPage: 'number' } },
      { key: 'list_comments', name: 'List Ticket Comments', description: 'Read the conversation on a ticket', inputs: [{ name: 'subdomain', type: 'string', label: 'Subdomain', required: true }, { name: 'ticket_id', type: 'number', label: 'Ticket number', required: true }, { name: 'max_results', type: 'number', label: 'Max results (up to 100)' }, { name: 'cursor', type: 'string', label: 'Page cursor' }], outputs: { comments: 'array', count: 'number', hasMore: 'boolean', nextCursor: 'string' } },
      { key: 'search_users', name: 'Search Users', description: 'Find people by email or name', inputs: [{ name: 'subdomain', type: 'string', label: 'Subdomain', required: true }, { name: 'query', type: 'string', label: 'Email or name', required: true }, { name: 'max_results', type: 'number', label: 'Max results (up to 100)' }], outputs: { users: 'array', count: 'number' } },
    ],
    triggers: [
      { key: 'new_ticket', name: 'New Ticket', description: 'Triggered when a new ticket is created (set the subdomain on the trigger)', outputs: { id: 'string', subject: 'string', description: 'string', status: 'string', priority: 'string', type: 'string', channel: 'string', requesterId: 'number', assigneeId: 'number', tags: 'array', createdAt: 'string', url: 'string' } },
    ],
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
    inputFields: [{ name: 'subdomain', type: 'string', label: 'Freshdesk subdomain', description: 'Your Freshdesk host prefix, e.g. acme for acme.freshdesk.com' }],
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
    authTypes: ['oauth2', 'bearer_token', 'api_key'],
    operations: [
      { key: 'create_page', name: 'Create Page', description: 'Create a child page or a data-source row. Writes data — put a Human Approval step before this.', inputs: [{ name: 'parent_id', type: 'string', label: 'Parent page or data source ID', required: true }, { name: 'parent_type', type: 'select', label: 'Parent type', options: ['page_id', 'data_source_id'] }, { name: 'title', type: 'string', label: 'Title', required: true }, { name: 'title_property', type: 'string', label: 'Title property name (data source rows; defaults to title)' }, { name: 'properties', type: 'object', label: 'Full data-source properties (optional)' }, { name: 'content', type: 'string', label: 'Content' }], outputs: { pageId: 'string', url: 'string' } },
      { key: 'query_database', name: 'Query Database', description: 'Query a Notion data source (or a database with exactly one data source)', inputs: [{ name: 'data_source_id', type: 'string', label: 'Data Source ID' }, { name: 'database_id', type: 'string', label: 'Database ID (legacy single-source fallback)' }, { name: 'filter', type: 'object', label: 'Filter' }, { name: 'sorts', type: 'array', label: 'Sorts' }, { name: 'start_cursor', type: 'string', label: 'Pagination cursor' }, { name: 'page_size', type: 'number', label: 'Page size (max 100)' }], outputs: { dataSourceId: 'string', results: 'array', hasMore: 'boolean', nextCursor: 'string' } },
      { key: 'update_page', name: 'Update Page', description: 'Update an existing page. Writes data — put a Human Approval step before this.', inputs: [{ name: 'page_id', type: 'string', label: 'Page ID', required: true }, { name: 'properties', type: 'object', label: 'Properties' }, { name: 'archived', type: 'boolean', label: 'Archive page (legacy alias)' }, { name: 'in_trash', type: 'boolean', label: 'Move to trash' }], outputs: { page: 'object' } },
      { key: 'append_blocks', name: 'Append Blocks', description: 'Append content blocks to a page. Writes data — put a Human Approval step before this.', inputs: [{ name: 'page_id', type: 'string', label: 'Page ID', required: true }, { name: 'children', type: 'array', label: 'Blocks', required: true }], outputs: { results: 'array' } },
    ],
    triggers: [
      { key: 'page_updated', name: 'Page Updated', description: 'On page update', outputs: { pageId: 'string', title: 'string' } },
      { key: 'new_page', name: 'New Page', description: 'Triggered when a new page is created in a watched Notion database', outputs: { id: 'string', url: 'string', title: 'string', parentId: 'string', parentType: 'string', createdBy: 'string', createdTime: 'string', lastEditedTime: 'string' } },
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
    // Credential-only, bring-your-own-key: the AI Agent node sends the customer's own OpenRouter key and the model id
    // the customer typed. LaylaFlow never supplies a key, a model list or a price for these models.
    key: 'openrouter',
    name: 'OpenRouter (your own key)',
    description: 'Use any OpenRouter model you choose in AI Agent workflow nodes. You manage the key and the models.',
    category: 'ai',
    logoUrl: '/integrations/custom-api.svg',
    isPremium: false,
    authTypes: ['api_key'],
    operations: [],
    triggers: [],
    inputFields: [],
  },
  {
    // Trigger-only: a public RSS or Atom feed needs no connection. The trigger polls the https feed URL.
    key: 'rss',
    name: 'RSS Feed',
    description: 'Start a workflow when a public RSS or Atom feed publishes a new item. No connection needed.',
    category: 'utility',
    logoUrl: '/integrations/custom-api.svg',
    isPremium: false,
    authTypes: [],
    operations: [],
    triggers: [
      { key: 'new_item', name: 'New Feed Item', description: 'Triggered when the feed publishes an item that was not there on the previous check. The first check only records what is already in the feed.', outputs: { title: 'string', link: 'string', summary: 'string', author: 'string', imageUrl: 'string', publishedAt: 'string', guid: 'string', feedUrl: 'string' } },
    ],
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
      { key: 'get_message', name: 'Get Message', description: 'Get message details by SID', inputs: [{ name: 'message_sid', type: 'string', label: 'Message SID', required: true }], outputs: { message: 'object' } },
      { key: 'list_messages', name: 'List Messages', description: 'List recent messages', inputs: [{ name: 'to', type: 'string', label: 'To filter' }, { name: 'from', type: 'string', label: 'From filter' }, { name: 'limit', type: 'number', label: 'Limit (max 100)' }], outputs: { messages: 'array' } },
    ],
    triggers: [
      { key: 'new_message', name: 'New Incoming Message', description: 'Checks for new incoming SMS or WhatsApp messages every few minutes and starts the workflow once per message', outputs: { sid: 'string', from: 'string', to: 'string', body: 'string', mediaCount: 'number', sentAt: 'string' } },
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
      { key: 'list_orders', name: 'List Orders', description: 'List recent Shopify orders', inputs: [{ name: 'limit', type: 'number', label: 'Limit (max 250)' }, { name: 'status', type: 'select', label: 'Order status', options: ['open', 'closed', 'cancelled', 'any'] }, { name: 'financial_status', type: 'string', label: 'Financial status filter' }], outputs: { orders: 'array' } },
      { key: 'update_order_tags', name: 'Update Order Tags', description: 'Replace the tags on a Shopify order. Writes data — put a Human Approval step before this.', inputs: [{ name: 'order_id', type: 'string', label: 'Order ID', required: true }, { name: 'tags', type: 'string', label: 'Tags (comma-separated)', required: true }], outputs: { order: 'object', tags: 'string' } },
      { key: 'get_product', name: 'Get Product', description: 'Get a single Shopify product with variants and inventory', inputs: [{ name: 'product_id', type: 'string', label: 'Product ID', required: true }], outputs: { product: 'object' } },
      { key: 'list_products', name: 'List Products', description: 'List recent Shopify products', inputs: [{ name: 'limit', type: 'number', label: 'Limit (max 250)' }], outputs: { products: 'array' } },
      { key: 'update_product_inventory', name: 'Update Product Variant Inventory', description: 'Set the available quantity at a location for a variant. Writes data — put a Human Approval step before this.', inputs: [{ name: 'inventory_item_id', type: 'string', label: 'Inventory Item ID', required: true }, { name: 'location_id', type: 'string', label: 'Location ID', required: true }, { name: 'available', type: 'number', label: 'Available quantity', required: true }], outputs: { inventory_level: 'object' } },
      { key: 'create_fulfillment', name: 'Create Fulfillment', description: 'Create a fulfillment for a Shopify fulfillment order with tracking details. Writes data — put a Human Approval step before this.', inputs: [{ name: 'fulfillment_order_id', type: 'string', label: 'Fulfillment Order ID', required: true }, { name: 'tracking_number', type: 'string', label: 'Tracking number', required: true }, { name: 'tracking_url', type: 'string', label: 'Tracking URL' }, { name: 'tracking_company', type: 'string', label: 'Tracking company' }, { name: 'line_items', type: 'array', label: 'Fulfillment order line items (optional: objects with id and quantity)' }], outputs: { fulfillment: 'object' } },
    ],
    triggers: [
      { key: 'new_order', name: 'New Order', description: 'Checks the shop for new orders every few minutes and starts the workflow once per order', outputs: { id: 'string', name: 'string', email: 'string', totalPrice: 'string', currency: 'string', financialStatus: 'string', items: 'array' } },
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
      { key: 'initiate_refund', name: 'Initiate Refund', description: 'Refund a Paystack transaction by reference. Writes data — put a Human Approval step before this.', inputs: [{ name: 'reference', type: 'string', label: 'Transaction reference', required: true }, { name: 'amount', type: 'number', label: 'Amount (positive smallest currency unit)' }, { name: 'customer_note', type: 'string', label: 'Customer note' }, { name: 'merchant_note', type: 'string', label: 'Merchant note' }, { name: 'refund_reference', type: 'string', label: 'Unique refund reference (8-64 characters)' }], outputs: { refund: 'object' } },
      { key: 'list_banks', name: 'List Banks', description: 'List banks for a country (nigeria, ghana, south_africa, kenya)', inputs: [{ name: 'country', type: 'string', label: 'Country' }], outputs: { banks: 'array' } },
    ],
    triggers: [
      { key: 'charge_success', name: 'Charge Success', description: 'On a successful Paystack charge (use a webhook_trigger node pointed at your Paystack webhook)', outputs: { reference: 'string', amount: 'number', customer: 'object' } },
      { key: 'new_transaction', name: 'New Successful Payment', description: 'Checks for successful payments every few minutes and starts the workflow once per payment. Use this if you cannot set a webhook URL on your Paystack dashboard', outputs: { id: 'string', reference: 'string', amount: 'number', amountDecimal: 'string', currency: 'string', channel: 'string', email: 'string', customerCode: 'string', paidAt: 'string', metadata: 'object' } },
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
      { key: 'new_transaction', name: 'New Successful Payment', description: 'Checks for successful payments every few minutes and starts the workflow once per payment. Use this if you cannot set a webhook URL on your Flutterwave dashboard', outputs: { id: 'string', reference: 'string', flwRef: 'string', amount: 'number', currency: 'string', paymentType: 'string', email: 'string', name: 'string', phone: 'string', paidAt: 'string' } },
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
    triggers: [
      { key: 'new_invoice', name: 'New Invoice', description: 'Checks for new invoices every few minutes and starts the workflow once per invoice', outputs: { id: 'string', number: 'string', customerId: 'string', customerName: 'string', email: 'string', invoiceDate: 'string', dueDate: 'string', total: 'number', balance: 'number', currency: 'string', createdAt: 'string' } },
    ],
    inputFields: [{ name: 'clientId', type: 'string', label: 'QuickBooks app Client ID', required: true }, { name: 'clientSecret', type: 'string', label: 'QuickBooks app Client Secret', required: true }, { name: 'refreshToken', type: 'string', label: 'Refresh token', required: true }, { name: 'realmId', type: 'string', label: 'QuickBooks company realm id', required: true }, { name: 'environment', type: 'select', label: 'Environment', options: ['production', 'sandbox'], description: 'Use sandbox for an Intuit sandbox company. Default: production.' }],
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
    triggers: [
      { key: 'new_or_updated_invoice', name: 'New or Updated Invoice', description: 'Checks for created or changed invoices every few minutes and starts the workflow once per change. Xero does not record when an invoice was created, so edits, approvals and payments also start it; filter on status if you only want new ones', outputs: { id: 'string', number: 'string', type: 'string', status: 'string', reference: 'string', contactId: 'string', contactName: 'string', invoiceDate: 'string', dueDate: 'string', total: 'number', amountDue: 'number', amountPaid: 'number', currency: 'string', updatedAt: 'string' } },
    ],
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
      { key: 'new_invitee', name: 'New Invitee', description: 'Triggered when a new invitee books a Calendly event (event-trigger node)', outputs: { id: 'string', uri: 'string', name: 'string', email: 'string', status: 'string', createdAt: 'string', eventUri: 'string', eventTypeUri: 'string', canceledAt: 'string', rescheduled: 'boolean' } },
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
      { key: 'new_response', name: 'New Response', description: 'Checks the form for new responses every few minutes and starts the workflow once per response', outputs: { responseId: 'string', submittedAt: 'string', answers: 'array', hidden: 'object' } },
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
      { key: 'new_response', name: 'New Form Response', description: 'Checks a form for new responses every few minutes and starts the workflow once per response, with no Apps Script needed. Answers are keyed by Google question id', outputs: { responseId: 'string', createTime: 'string', lastSubmittedTime: 'string', respondentEmail: 'string', answers: 'object' } },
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
    triggers: [
      { key: 'new_recording', name: 'New Cloud Recording', description: 'Checks for new cloud recordings every few minutes and starts the workflow once per recorded meeting. Needs the recording:read:admin scope, and user:read:admin unless you name one user', outputs: { uuid: 'string', meetingId: 'string', topic: 'string', hostId: 'string', hostEmail: 'string', startTime: 'string', durationMinutes: 'number', fileTypes: 'array', recordingCount: 'number', totalSizeBytes: 'number', shareUrl: 'string' } },
    ],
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
    triggers: [
      { key: 'new_issue', name: 'New Issue', description: 'Triggered when a new issue is created in the Jira cloud site', outputs: { id: 'string', key: 'string', summary: 'string', projectKey: 'string', projectName: 'string', statusName: 'string', assigneeId: 'string', assigneeDisplayName: 'string', reporterId: 'string', reporterDisplayName: 'string', created: 'string' } },
    ],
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
    triggers: [
      { key: 'new_issue', name: 'New Issue', description: 'Triggered when a new issue is created in Linear', outputs: { id: 'string', identifier: 'string', title: 'string', teamId: 'string', teamKey: 'string', assigneeId: 'string', assigneeName: 'string', status: 'string', priority: 'number', url: 'string', createdAt: 'string' } },
    ],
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
    triggers: [
      { key: 'new_task', name: 'New Task', description: 'Triggered when a new task is created in Todoist', outputs: { id: 'string', content: 'string', projectId: 'string', sectionId: 'string', parentId: 'string', priority: 'number', url: 'string', createdAt: 'string' } },
    ],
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
      { key: 'upload_file', name: 'Upload File', description: 'Upload a file to the customer\'s Dropbox. Writes data — put a Human Approval step before this.', inputs: [{ name: 'path', type: 'string', label: 'Destination path (e.g. /LaylaFlow/invoice.pdf)', required: true }, { name: 'content', type: 'string', label: 'File content (text or binary)', required: true }], outputs: { file: 'object' } },
      { key: 'list_folder', name: 'List Folder', description: 'List the contents of a Dropbox folder', inputs: [{ name: 'path', type: 'string', label: 'Folder path (empty for root)' }, { name: 'recursive', type: 'boolean', label: 'Recursive' }, { name: 'limit', type: 'number', label: 'Limit (max 2000)' }], outputs: { entries: 'array', has_more: 'boolean' } },
      { key: 'get_file_metadata', name: 'Get File Metadata', description: 'Get metadata for a single Dropbox file or folder', inputs: [{ name: 'path', type: 'string', label: 'File or folder path', required: true }], outputs: { metadata: 'object' } },
      { key: 'create_shared_link', name: 'Create Shared Link', description: 'Create a shared link for a Dropbox file or folder. Writes data — put a Human Approval step before this.', inputs: [{ name: 'path', type: 'string', label: 'File or folder path', required: true }, { name: 'short_url', type: 'boolean', label: 'Short URL' }], outputs: { link: 'object' } },
    ],
    triggers: [
      { key: 'new_or_updated_file', name: 'New or Updated File', description: 'Watches a folder (and its subfolders) every few minutes and starts the workflow once per added or changed file. Dropbox does not say which, so edits also start it; use the revision and modified times to filter', outputs: { id: 'string', name: 'string', pathDisplay: 'string', size: 'number', rev: 'string', serverModified: 'string', clientModified: 'string', contentHash: 'string' } },
    ],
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
      { key: 'new_attendee', name: 'New Attendee', description: 'Checks an event for new attendees every few minutes and starts the workflow once per attendee. Set the event id on the trigger', outputs: { id: 'string', orderId: 'string', eventId: 'string', status: 'string', ticketClass: 'string', email: 'string', name: 'string', firstName: 'string', lastName: 'string', createdAt: 'string' } },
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
    category: 'social',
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
    description: 'Publish posts, reply to mentions, search recent posts, and read account/post data on X (Bearer OAuth user access token)',
    category: 'social',
    logoUrl: '/integrations/x.svg',
    isPremium: false,
    authTypes: ['bearer_token', 'oauth2'],
    operations: [
      { key: 'post_tweet', name: 'Post Tweet', description: 'Post a tweet. Writes data — put a Human Approval step before this.', inputs: [{ name: 'text', type: 'string', label: 'Tweet text', required: true }], outputs: { tweet: 'object' } },
      { key: 'reply_to_tweet', name: 'Reply to Tweet', description: 'Reply to a Tweet by ID. X may restrict replies unless the original author mentioned your account or quoted one of your posts. Writes data — put a Human Approval step before this.', inputs: [{ name: 'tweet_id', type: 'string', label: 'Tweet ID to reply to', required: true }, { name: 'text', type: 'string', label: 'Reply text', required: true }], outputs: { tweet: 'object' } },
      { key: 'search_recent', name: 'Search Recent Tweets', description: 'Search recent tweets (last 7 days) for a query', inputs: [{ name: 'query', type: 'string', label: 'Search query', required: true }, { name: 'max_results', type: 'number', label: 'Max results (10-100)' }], outputs: { tweets: 'array', meta: 'object' } },
      { key: 'get_tweet', name: 'Get Tweet', description: 'Get a single tweet by id', inputs: [{ name: 'tweet_id', type: 'string', label: 'Tweet ID', required: true }], outputs: { tweet: 'object' } },
      { key: 'get_user', name: 'Get User', description: 'Get a single X user by username', inputs: [{ name: 'username', type: 'string', label: 'Username', required: true }], outputs: { user: 'object' } },
    ],
    triggers: [
      { key: 'new_mention', name: 'New Mention', description: 'Triggered when a new post mentions the connected X account (requires tweet.read and users.read)', outputs: { id: 'string', text: 'string', authorId: 'string', username: 'string', createdAt: 'string', conversationId: 'string', url: 'string' } },
    ],
    inputFields: [],
  },
  {
    key: 'wordpress',
    name: 'WordPress',
    description: 'Publish and update posts, read comments and reply to them on your own WordPress site. Connect with a username and an Application Password.',
    category: 'marketing',
    logoUrl: '/integrations/wordpress.svg',
    isPremium: false,
    authTypes: ['basic_auth'],
    operations: [
      { key: 'get_user', name: 'Get Current User', description: 'Get the WordPress user the credentials belong to', inputs: [], outputs: { user: 'object' } },
      { key: 'list_posts', name: 'List Posts', description: 'List posts, newest first', inputs: [{ name: 'per_page', type: 'number', label: 'Per page (max 100)' }, { name: 'status', type: 'string', label: 'Status (draft, publish, pending, private, future)' }, { name: 'search', type: 'string', label: 'Search text' }], outputs: { posts: 'array' } },
      { key: 'get_post', name: 'Get Post', description: 'Get one post by ID', inputs: [{ name: 'post_id', type: 'string', label: 'Post ID', required: true }], outputs: { post: 'object' } },
      { key: 'create_post', name: 'Create Post', description: 'Create a post. Saved as a draft unless Status is publish. Writes data — put a Human Approval step before publishing.', inputs: [{ name: 'title', type: 'string', label: 'Title', required: true }, { name: 'content', type: 'string', label: 'Content (HTML)' }, { name: 'excerpt', type: 'string', label: 'Excerpt' }, { name: 'status', type: 'string', label: 'Status (default draft)' }, { name: 'categories', type: 'string', label: 'Category IDs, comma separated' }], outputs: { post: 'object' } },
      { key: 'update_post', name: 'Update Post', description: 'Change a post. Writes data — put a Human Approval step before this.', inputs: [{ name: 'post_id', type: 'string', label: 'Post ID', required: true }, { name: 'title', type: 'string', label: 'Title' }, { name: 'content', type: 'string', label: 'Content (HTML)' }, { name: 'excerpt', type: 'string', label: 'Excerpt' }, { name: 'status', type: 'string', label: 'Status' }, { name: 'categories', type: 'string', label: 'Category IDs, comma separated' }], outputs: { post: 'object' } },
      { key: 'list_comments', name: 'List Comments', description: 'List comments, newest first', inputs: [{ name: 'post_id', type: 'string', label: 'Only on this post ID' }, { name: 'per_page', type: 'number', label: 'Per page (max 100)' }], outputs: { comments: 'array' } },
      { key: 'reply_to_comment', name: 'Reply to Comment', description: 'Reply to a comment as the connected user. Writes data — put a Human Approval step before this.', inputs: [{ name: 'post_id', type: 'string', label: 'Post ID', required: true }, { name: 'comment_id', type: 'string', label: 'Comment ID to reply to', required: true }, { name: 'content', type: 'string', label: 'Reply text', required: true }], outputs: { comment: 'object' } },
      { key: 'list_categories', name: 'List Categories', description: 'List post categories', inputs: [{ name: 'per_page', type: 'number', label: 'Per page (max 100)' }], outputs: { categories: 'array' } },
    ],
    triggers: [
      { key: 'new_comment', name: 'New Comment', description: 'Triggered when a new approved comment appears on your site. Comments written by the connected user are ignored by default.', outputs: { id: 'string', text: 'string', postId: 'string', parentId: 'string', authorId: 'string', authorName: 'string', createdAt: 'string', url: 'string' } },
    ],
    inputFields: [{ name: 'baseUrl', type: 'string', label: 'WordPress site URL', required: true, placeholder: 'https://example.com' }],
  },
  {
    key: 'redis',
    name: 'Redis',
    description: 'Read, list, set and delete keys in your own Redis. Connect with a rediss:// address (TLS is required). Only a fixed set of safe commands is available.',
    category: 'database',
    logoUrl: '/integrations/redis.svg',
    isPremium: false,
    authTypes: ['api_key'],
    operations: [
      { key: 'get_value', name: 'Get Value', description: 'Read one key. Works for text values, hashes, lists, sets and sorted sets (up to 200 items of a collection).', inputs: [{ name: 'key', type: 'string', label: 'Key', required: true }], outputs: { exists: 'boolean', type: 'string', value: 'object', ttlSeconds: 'number' } },
      { key: 'list_keys', name: 'List Keys', description: 'List key names matching a pattern (for example user:*). Uses SCAN, so it never blocks the server.', inputs: [{ name: 'pattern', type: 'string', label: 'Pattern (default *)', placeholder: 'user:*' }, { name: 'limit', type: 'number', label: 'Limit (default 50, max 500)' }], outputs: { keys: 'array', count: 'number', truncated: 'boolean' } },
      { key: 'update_value', name: 'Set Value', description: 'Set one text key, replacing any value it holds. Writes data — put a Human Approval step before this.', inputs: [{ name: 'key', type: 'string', label: 'Key', required: true }, { name: 'value', type: 'string', label: 'Value', required: true }, { name: 'ttl_seconds', type: 'number', label: 'Expire after (seconds)' }, { name: 'only_if_missing', type: 'boolean', label: 'Only if the key does not exist' }], outputs: { key: 'string', set: 'boolean' } },
      { key: 'delete_key', name: 'Delete Key', description: 'Delete one key. Writes data — put a Human Approval step before this.', inputs: [{ name: 'key', type: 'string', label: 'Key', required: true }], outputs: { key: 'string', deleted: 'boolean' } },
    ],
    triggers: [],
    inputFields: [{ name: 'sslMode', type: 'select', label: 'SSL mode (verify checks the certificate; no-verify only if your provider uses its own certificate authority)', options: ['verify', 'no-verify'] }],
  },
  {
    key: 'odoo',
    name: 'Odoo',
    description: 'Read and update contacts, orders, products and any other record in your own Odoo. Connect with your login, an API key and the database name.',
    category: 'crm',
    logoUrl: '/integrations/odoo.svg',
    isPremium: false,
    authTypes: ['basic_auth'],
    operations: [
      { key: 'list_records', name: 'List Records', description: 'Search records of any Odoo model, for example res.partner (contacts), sale.order, product.template', inputs: [{ name: 'model', type: 'string', label: 'Odoo model (for example res.partner)', required: true, placeholder: 'res.partner' }, { name: 'domain', type: 'string', label: 'Filter (JSON list)', placeholder: '[["email","ilike","@acme.com"]]' }, { name: 'fields', type: 'string', label: 'Fields, comma separated', placeholder: 'name,email,phone' }, { name: 'limit', type: 'number', label: 'Limit (default 20, max 100)' }, { name: 'offset', type: 'number', label: 'Skip this many' }, { name: 'order', type: 'string', label: 'Order, for example create_date desc' }], outputs: { records: 'array' } },
      { key: 'get_record', name: 'Get Record', description: 'Get one record by ID', inputs: [{ name: 'model', type: 'string', label: 'Odoo model (for example res.partner)', required: true, placeholder: 'res.partner' }, { name: 'record_id', type: 'number', label: 'Record ID', required: true }, { name: 'fields', type: 'string', label: 'Fields, comma separated' }], outputs: { record: 'object' } },
      { key: 'create_record', name: 'Create Record', description: 'Create a record in any Odoo model. Writes data — put a Human Approval step before this.', inputs: [{ name: 'model', type: 'string', label: 'Odoo model (for example res.partner)', required: true, placeholder: 'res.partner' }, { name: 'values', type: 'string', label: 'Values (JSON object)', required: true, placeholder: '{"name":"Acme","email":"hello@acme.com"}' }], outputs: { id: 'number' } },
      { key: 'update_record', name: 'Update Record', description: 'Change fields of one record. Writes data — put a Human Approval step before this.', inputs: [{ name: 'model', type: 'string', label: 'Odoo model (for example res.partner)', required: true, placeholder: 'res.partner' }, { name: 'record_id', type: 'number', label: 'Record ID', required: true }, { name: 'values', type: 'string', label: 'Values (JSON object)', required: true }], outputs: { updated: 'boolean', id: 'number' } },
    ],
    triggers: [],
    inputFields: [{ name: 'baseUrl', type: 'string', label: 'Odoo server URL', required: true, placeholder: 'https://mycompany.odoo.com' }, { name: 'database', type: 'string', label: 'Database name', required: true }],
  },
  {
    key: 'cloudflare',
    name: 'Cloudflare',
    description: 'Manage your domains on Cloudflare: list zones and DNS records, add, change or remove records, and purge the cache. Connect with an API token limited to the zones you choose.',
    category: 'developer',
    logoUrl: '/integrations/cloudflare.svg',
    isPremium: false,
    authTypes: ['api_key'],
    operations: [
      { key: 'list_zones', name: 'List Zones', description: 'List the domains (zones) the token can see', inputs: [{ name: 'name', type: 'string', label: 'Only this domain' }, { name: 'per_page', type: 'number', label: 'Per page (max 50)' }], outputs: { zones: 'array' } },
      { key: 'list_dns_records', name: 'List DNS Records', description: 'List the DNS records of a zone', inputs: [{ name: 'zone_id', type: 'string', label: 'Zone ID', required: true }, { name: 'type', type: 'select', label: 'Type', options: ['A', 'AAAA', 'CNAME', 'TXT', 'MX', 'NS', 'SRV', 'CAA'] }, { name: 'name', type: 'string', label: 'Only this name' }, { name: 'per_page', type: 'number', label: 'Per page (max 100)' }], outputs: { records: 'array' } },
      { key: 'create_dns_record', name: 'Create DNS Record', description: 'Add a DNS record to a zone. Writes data — put a Human Approval step before this.', inputs: [{ name: 'zone_id', type: 'string', label: 'Zone ID', required: true }, { name: 'type', type: 'select', label: 'Type', required: true, options: ['A', 'AAAA', 'CNAME', 'TXT', 'MX', 'NS', 'SRV', 'CAA'] }, { name: 'name', type: 'string', label: 'Name (www or www.example.com)', required: true }, { name: 'content', type: 'string', label: 'Content (IP address, target host or text)', required: true }, { name: 'ttl', type: 'number', label: 'TTL in seconds (1 = automatic)' }, { name: 'proxied', type: 'boolean', label: 'Proxied through Cloudflare' }, { name: 'comment', type: 'string', label: 'Comment' }], outputs: { record: 'object' } },
      { key: 'update_dns_record', name: 'Update DNS Record', description: 'Change a DNS record. Writes data — put a Human Approval step before this.', inputs: [{ name: 'zone_id', type: 'string', label: 'Zone ID', required: true }, { name: 'record_id', type: 'string', label: 'DNS record ID', required: true }, { name: 'type', type: 'select', label: 'Type', options: ['A', 'AAAA', 'CNAME', 'TXT', 'MX', 'NS', 'SRV', 'CAA'] }, { name: 'name', type: 'string', label: 'Name (www or www.example.com)' }, { name: 'content', type: 'string', label: 'Content (IP address, target host or text)' }, { name: 'ttl', type: 'number', label: 'TTL in seconds (1 = automatic)' }, { name: 'proxied', type: 'boolean', label: 'Proxied through Cloudflare' }, { name: 'comment', type: 'string', label: 'Comment' }], outputs: { record: 'object' } },
      { key: 'delete_dns_record', name: 'Delete DNS Record', description: 'Remove a DNS record. Writes data — put a Human Approval step before this.', inputs: [{ name: 'zone_id', type: 'string', label: 'Zone ID', required: true }, { name: 'record_id', type: 'string', label: 'DNS record ID', required: true }], outputs: { deleted: 'boolean', id: 'string' } },
      { key: 'delete_cached_files', name: 'Purge Cache', description: 'Purge cached files for a zone: a list of file URLs (up to 30) or everything. Writes data — put a Human Approval step before this.', inputs: [{ name: 'zone_id', type: 'string', label: 'Zone ID', required: true }, { name: 'files', type: 'string', label: 'File URLs, one per line' }, { name: 'purge_everything', type: 'boolean', label: 'Purge everything' }], outputs: { id: 'string' } },
    ],
    triggers: [],
    inputFields: [],
  },
  {
    key: 'postgres',
    name: 'Postgres',
    description: 'Read rows from your own Postgres database and, behind a Human Approval step, insert, update or delete. Connect with a connection string. Public hosts only, TLS required.',
    category: 'database',
    logoUrl: '/integrations/postgres.svg',
    isPremium: false,
    authTypes: ['api_key'],
    operations: [
      { key: 'list_tables', name: 'List Tables', description: 'List the tables and columns in the database', inputs: [], outputs: { tables: 'array' } },
      { key: 'fetch_rows', name: 'Fetch Rows', description: 'Run a SELECT query. Read only: the database refuses any change. Put values in Parameters ($1, $2, ...), not in the SQL text.', inputs: [{ name: 'sql', type: 'string', label: 'SELECT query', required: true, placeholder: 'SELECT id, email FROM customers WHERE plan = $1' }, { name: 'params', type: 'string', label: 'Parameters (JSON list)', placeholder: '["pro"]' }, { name: 'max_rows', type: 'number', label: 'Max rows (default 100, up to 1000)' }], outputs: { rows: 'array', rowCount: 'number', truncated: 'boolean', columns: 'array' } },
      { key: 'update_data', name: 'Update Data', description: 'Run one INSERT, UPDATE or DELETE. Writes data: put a Human Approval step before this. An UPDATE or DELETE with no WHERE is refused, and a change touching more than Max rows affected is rolled back.', inputs: [{ name: 'sql', type: 'string', label: 'INSERT, UPDATE or DELETE', required: true, placeholder: 'UPDATE customers SET plan = $1 WHERE id = $2' }, { name: 'params', type: 'string', label: 'Parameters (JSON list)', placeholder: '["pro", 42]' }, { name: 'max_rows_affected', type: 'number', label: 'Max rows affected (default 1000)' }, { name: 'allow_all_rows', type: 'boolean', label: 'Allow UPDATE/DELETE without WHERE' }], outputs: { rowCount: 'number', rows: 'array' } },
    ],
    triggers: [],
    inputFields: [{ name: 'sslMode', type: 'select', label: 'SSL mode (verify checks the certificate; no-verify only if your provider uses its own certificate authority)', options: ['verify', 'no-verify'] }],
  },
  {
    key: 'mysql',
    name: 'MySQL',
    description: 'Read rows from your own MySQL or MariaDB database and, behind a Human Approval step, insert, update or delete. Connect with a connection string. Public hosts only, TLS required.',
    category: 'database',
    logoUrl: '/integrations/mysql.svg',
    isPremium: false,
    authTypes: ['api_key'],
    operations: [
      { key: 'list_tables', name: 'List Tables', description: 'List the tables and columns in the database', inputs: [], outputs: { tables: 'array' } },
      { key: 'fetch_rows', name: 'Fetch Rows', description: 'Run a SELECT query. Read only: the database refuses any change. Put values in Parameters (?), not in the SQL text.', inputs: [{ name: 'sql', type: 'string', label: 'SELECT query', required: true, placeholder: 'SELECT id, email FROM customers WHERE plan = ?' }, { name: 'params', type: 'string', label: 'Parameters (JSON list)', placeholder: '["pro"]' }, { name: 'max_rows', type: 'number', label: 'Max rows (default 100, up to 1000)' }], outputs: { rows: 'array', rowCount: 'number', truncated: 'boolean', columns: 'array' } },
      { key: 'update_data', name: 'Update Data', description: 'Run one INSERT, UPDATE or DELETE. Writes data: put a Human Approval step before this. An UPDATE or DELETE with no WHERE is refused, and a change touching more than Max rows affected is rolled back.', inputs: [{ name: 'sql', type: 'string', label: 'INSERT, UPDATE or DELETE', required: true, placeholder: 'UPDATE customers SET plan = ? WHERE id = ?' }, { name: 'params', type: 'string', label: 'Parameters (JSON list)', placeholder: '["pro", 42]' }, { name: 'max_rows_affected', type: 'number', label: 'Max rows affected (default 1000)' }, { name: 'allow_all_rows', type: 'boolean', label: 'Allow UPDATE/DELETE without WHERE' }], outputs: { rowCount: 'number', insertId: 'string' } },
    ],
    triggers: [],
    inputFields: [{ name: 'sslMode', type: 'select', label: 'SSL mode (verify checks the certificate; no-verify only if your provider uses its own certificate authority)', options: ['verify', 'no-verify'] }],
  },
  {
    key: 'mastodon',
    name: 'Mastodon',
    description: 'Federated social networking: monitor mentions, publish statuses and reply to conversations on the connected Mastodon instance.',
    category: 'social',
    logoUrl: '/integrations/mastodon.svg',
    isPremium: false,
    authTypes: ['bearer_token'],
    operations: [
      { key: 'get_account', name: 'Get Account', description: 'Get the authenticated Mastodon account', inputs: [], outputs: { account: 'object' } },
      { key: 'list_statuses', name: 'List Statuses', description: 'List statuses by account', inputs: [{ name: 'account_id', type: 'string', label: 'Account ID', required: true }], outputs: { statuses: 'array' } },
      { key: 'create_status', name: 'Create Status', description: 'Publish a new status. For a reply, set in_reply_to_id. Writes data — put a Human Approval step before this.', inputs: [{ name: 'status', type: 'string', label: 'Status text', required: true }, { name: 'visibility', type: 'string', label: 'Visibility (public, unlisted, private, direct)' }, { name: 'in_reply_to_id', type: 'string', label: 'Status ID to reply to' }], outputs: { status: 'object' } },
      { key: 'reply_to_status', name: 'Reply to Status', description: 'Reply to an existing Mastodon status. Writes data — put a Human Approval step before this.', inputs: [{ name: 'status_id', type: 'string', label: 'Status ID to reply to', required: true }, { name: 'text', type: 'string', label: 'Reply text', required: true }, { name: 'visibility', type: 'string', label: 'Visibility' }], outputs: { status: 'object' } },
    ],
    triggers: [
      { key: 'new_mention', name: 'New Mention', description: 'Triggered when someone mentions the connected Mastodon account (requires read:notifications)', outputs: { id: 'string', text: 'string', senderId: 'string', username: 'string', createdAt: 'string', statusId: 'string', url: 'string' } },
    ],
    inputFields: [{ name: 'baseUrl', type: 'string', label: 'Mastodon instance URL', required: true, placeholder: 'https://mastodon.social' }],
  },
  {
    key: 'linkedin',
    name: 'LinkedIn',
    description: 'Post shares to the user\'s LinkedIn feed and read profile/posts (Bearer OAuth2 access token)',
    category: 'social',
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
    description: 'Instagram for Business as its own app: publish photos, Reels, Stories and carousels, manage comments, send messages and read insights via the Meta Graph API',
    category: 'social',
    logoUrl: '/integrations/instagram.svg',
    isPremium: false,
    authTypes: ['oauth2', 'bearer_token', 'api_key'],
    operations: [
      { key: 'list_media', group: 'Media', name: 'List Media', description: 'List recent media for the Instagram Business Account (max 100 per page)', inputs: [{ name: 'limit', type: 'string', label: 'Page size (max 100)' }], outputs: { media: 'array' } },
      { key: 'get_media', group: 'Media', name: 'Get Media', description: 'Get a single Instagram media item by id', inputs: [{ name: 'media_id', type: 'string', label: 'Media ID', required: true }], outputs: { media: 'object' } },
      { key: 'publish_photo', group: 'Media', name: 'Publish a Photo', description: 'Publish a photo post from a public HTTPS image URL (JPEG). Writes data — put a Human Approval step before this.', inputs: [{ name: 'image_url', type: 'string', label: 'Image URL (public HTTPS)', required: true }, { name: 'caption', type: 'string', label: 'Caption (max 2200 characters)' }], outputs: { id: 'string', published: 'boolean' } },
      { key: 'publish_reel', group: 'Media', name: 'Publish a Reel', description: 'Publish a Reel from a public HTTPS video URL (3 to 90 seconds, 9:16). Waits for Instagram to process the video. Writes data — put a Human Approval step before this.', inputs: [{ name: 'video_url', type: 'string', label: 'Video URL (public HTTPS)', required: true }, { name: 'caption', type: 'string', label: 'Caption (max 2200 characters)' }, { name: 'share_to_feed', type: 'string', label: 'Also show on the main feed (true or false)' }], outputs: { id: 'string', published: 'boolean' } },
      { key: 'publish_story', group: 'Media', name: 'Publish a Story', description: 'Publish a Story from a public HTTPS image or video URL. Give one of the two. Writes data — put a Human Approval step before this.', inputs: [{ name: 'image_url', type: 'string', label: 'Image URL (public HTTPS)' }, { name: 'video_url', type: 'string', label: 'Video URL (public HTTPS)' }], outputs: { id: 'string', published: 'boolean' } },
      { key: 'publish_carousel', group: 'Media', name: 'Publish a Carousel', description: 'Publish a swipeable post of 2 to 10 photos (one image URL per line). Writes data — put a Human Approval step before this.', inputs: [{ name: 'image_urls', type: 'string', label: 'Image URLs (one per line)', required: true }, { name: 'caption', type: 'string', label: 'Caption (max 2200 characters)' }], outputs: { id: 'string', published: 'boolean' } },
      { key: 'create_media_container', group: 'Media', name: 'Create Image Container', description: 'Create an unpublished Instagram image container from a public HTTPS image URL (two-step publishing). Writes data — put a Human Approval step before this.', inputs: [{ name: 'image_url', type: 'string', label: 'Public HTTPS image URL', required: true }, { name: 'caption', type: 'string', label: 'Caption (max 2200 characters)' }], outputs: { creation_id: 'string', status: 'string' } },
      { key: 'publish_media_container', group: 'Media', name: 'Publish Image Container', description: 'Publish a previously created Instagram media container. Writes data — put a Human Approval step before this.', inputs: [{ name: 'creation_id', type: 'string', label: 'Media container ID', required: true }], outputs: { id: 'string', published: 'boolean' } },
      { key: 'list_stories', group: 'Media', name: 'List Stories', description: 'List your Stories that are live right now', inputs: [{ name: 'limit', type: 'string', label: 'Page size (max 100)' }], outputs: { stories: 'array' } },
      { key: 'list_mentions', group: 'Media', name: 'List Posts You Are Tagged In', description: 'List posts by other people that tag your account', inputs: [{ name: 'limit', type: 'string', label: 'Page size (max 100)' }], outputs: { mentions: 'array' } },
      { key: 'get_publishing_limit', group: 'Media', name: 'Get Publishing Limit', description: 'Check how many posts the account can still publish in the current 24 hours', inputs: [], outputs: { limit: 'object' } },
      { key: 'get_comments', group: 'Comments', name: 'Get Comments', description: 'List comments on an Instagram media item (max 100 per page)', inputs: [{ name: 'media_id', type: 'string', label: 'Media ID', required: true }, { name: 'limit', type: 'string', label: 'Page size (max 100)' }], outputs: { comments: 'array' } },
      { key: 'get_comment', group: 'Comments', name: 'Get a Comment', description: 'Read one comment by its ID', inputs: [{ name: 'comment_id', type: 'string', label: 'Comment ID', required: true }], outputs: { comment: 'object' } },
      { key: 'list_replies', group: 'Comments', name: 'List Comment Replies', description: 'List the replies under a comment', inputs: [{ name: 'comment_id', type: 'string', label: 'Comment ID', required: true }, { name: 'limit', type: 'string', label: 'Page size (max 100)' }], outputs: { replies: 'array' } },
      { key: 'create_comment', group: 'Comments', name: 'Create a Comment', description: 'Comment on one of your posts. Writes data — put a Human Approval step before this.', inputs: [{ name: 'media_id', type: 'string', label: 'Media ID', required: true }, { name: 'message', type: 'string', label: 'Comment text', required: true }], outputs: { id: 'string' } },
      { key: 'reply_to_comment', group: 'Comments', name: 'Reply to Comment', description: 'Reply to a comment on an Instagram Business post. Writes data — put a Human Approval step before this.', inputs: [{ name: 'comment_id', type: 'string', label: 'Comment ID', required: true }, { name: 'message', type: 'string', label: 'Reply message', required: true }], outputs: { id: 'string' } },
      { key: 'hide_comment', group: 'Comments', name: 'Hide a Comment', description: 'Hide a comment from public view (the author still sees it). Writes data — put a Human Approval step before this.', inputs: [{ name: 'comment_id', type: 'string', label: 'Comment ID', required: true }], outputs: { id: 'string', hidden: 'boolean' } },
      { key: 'unhide_comment', group: 'Comments', name: 'Unhide a Comment', description: 'Show a previously hidden comment again. Writes data — put a Human Approval step before this.', inputs: [{ name: 'comment_id', type: 'string', label: 'Comment ID', required: true }], outputs: { id: 'string', hidden: 'boolean' } },
      { key: 'delete_comment', group: 'Comments', name: 'Delete a Comment', description: 'Delete a comment on your post. Writes data — put a Human Approval step before this.', inputs: [{ name: 'comment_id', type: 'string', label: 'Comment ID', required: true }], outputs: { id: 'string', deleted: 'boolean' } },
      { key: 'set_comments_enabled', group: 'Comments', name: 'Turn Comments On or Off', description: 'Allow or block new comments on one of your posts (enabled = true or false). Writes data — put a Human Approval step before this.', inputs: [{ name: 'media_id', type: 'string', label: 'Media ID', required: true }, { name: 'enabled', type: 'string', label: 'Enabled (true or false)', required: true }], outputs: { id: 'string', comments_enabled: 'boolean' } },
      { key: 'send_private_reply', group: 'Messages', name: 'Send a Private Reply', description: 'Send one direct message to the person who wrote a comment (within 7 days of the comment). Writes data — put a Human Approval step before this.', inputs: [{ name: 'comment_id', type: 'string', label: 'Comment ID', required: true }, { name: 'text', type: 'string', label: 'Message (max 1000 characters)', required: true }], outputs: { recipient_id: 'string', message_id: 'string' } },
      { key: 'send_message', group: 'Messages', name: 'Send a Direct Message', description: 'Reply in Instagram Direct, inside the 24-hour window after the person last messaged you. Writes data — put a Human Approval step before this.', inputs: [{ name: 'recipient_id', type: 'string', label: 'Sender ID (IGSID) from the incoming message', required: true }, { name: 'text', type: 'string', label: 'Message (max 1000 characters)', required: true }], outputs: { recipient_id: 'string', message_id: 'string' } },
      { key: 'get_media_insights', group: 'Insights', name: 'Get Post Insights', description: 'Reach, likes, comments, shares and saves for one post.', inputs: [{ name: 'media_id', type: 'string', label: 'Media ID', required: true }, { name: 'metrics', type: 'string', label: 'Metrics, comma-separated (optional)' }], outputs: { media_id: 'string', insights: 'object' } },
      { key: 'get_account_insights', group: 'Insights', name: 'Get Account Insights', description: 'Account reach and other daily metrics.', inputs: [{ name: 'metrics', type: 'string', label: 'Metrics, comma-separated (optional)' }], outputs: { insights: 'array' } },
      { key: 'get_user', group: 'Account', name: 'Get User', description: 'Get the Instagram Business Account profile', inputs: [], outputs: { username: 'string', followers_count: 'number', media_count: 'number', biography: 'string' } },
    ],
    triggers: [
      { key: 'new_comment', name: 'New Comment', description: 'Triggered when a new comment appears on recent media of the connected Instagram Business Account', outputs: { id: 'string', text: 'string', username: 'string', timestamp: 'string', mediaId: 'string', permalink: 'string' } },
    ],
    inputFields: [{ name: 'instagram_account_id', type: 'string', label: 'Instagram Business Account ID', required: true }],
  },
  {
    key: 'facebook_pages',
    name: 'Facebook Pages',
    description: 'Manage a Facebook Page: posts, photos, videos, Reels, comments and page details via the Meta Graph API',
    category: 'social',
    logoUrl: '/integrations/facebook-pages.svg',
    isPremium: false,
    authTypes: ['oauth2', 'bearer_token', 'api_key'],
    operations: [
      { key: 'list_posts', group: 'Posts', name: 'List Posts', description: 'List recent posts published by the connected Facebook Page', inputs: [{ name: 'limit', type: 'string', label: 'Page size (max 100)' }], outputs: { posts: 'array', paging: 'object' } },
      { key: 'get_post', group: 'Posts', name: 'Get a Post', description: 'Read a Facebook Page post by its Graph API ID', inputs: [{ name: 'post_id', type: 'string', label: 'Post ID', required: true }], outputs: { post: 'object' } },
      { key: 'get_post_reactions', group: 'Posts', name: 'Get Post Reactions', description: 'Return the number of reactions on a post', inputs: [{ name: 'post_id', type: 'string', label: 'Post ID', required: true }], outputs: { post_id: 'string', total_count: 'number' } },
      { key: 'create_post', group: 'Posts', name: 'Create a Post', description: 'Publish a text or link post to the connected Facebook Page. Writes data — put a Human Approval step before this.', inputs: [{ name: 'message', type: 'string', label: 'Post message', required: true }, { name: 'link', type: 'string', label: 'Link URL (optional)' }], outputs: { id: 'string', post: 'object' } },
      { key: 'create_post_with_photos', group: 'Posts', name: 'Create a Post with Photos', description: 'Publish one post with several photos (1 to 10 HTTPS image URLs, one per line). Writes data — put a Human Approval step before this.', inputs: [{ name: 'message', type: 'string', label: 'Post message (optional)' }, { name: 'photo_urls', type: 'string', label: 'Photo URLs (one per line)', required: true }], outputs: { id: 'string', photo_count: 'number' } },
      { key: 'edit_post', group: 'Posts', name: 'Edit a Post', description: 'Change the text of a post the Page published. Writes data — put a Human Approval step before this.', inputs: [{ name: 'post_id', type: 'string', label: 'Post ID', required: true }, { name: 'message', type: 'string', label: 'New text', required: true }], outputs: { id: 'string', success: 'boolean' } },
      { key: 'delete_post', group: 'Posts', name: 'Delete a Post', description: 'Delete a post the Page published. Writes data — put a Human Approval step before this.', inputs: [{ name: 'post_id', type: 'string', label: 'Post ID', required: true }], outputs: { id: 'string', deleted: 'boolean' } },
      { key: 'like_post', group: 'Posts', name: 'Like a Post', description: 'Like a post or comment as the Page. Writes data — put a Human Approval step before this.', inputs: [{ name: 'post_id', type: 'string', label: 'Post ID', required: true }], outputs: { id: 'string', liked: 'boolean' } },
      { key: 'unlike_post', group: 'Posts', name: 'Unlike a Post', description: 'Remove the Page\'s like from a post or comment. Writes data — put a Human Approval step before this.', inputs: [{ name: 'post_id', type: 'string', label: 'Post ID', required: true }], outputs: { id: 'string', liked: 'boolean' } },
      { key: 'list_videos', group: 'Videos', name: 'List Videos', description: 'List videos on the Page', inputs: [{ name: 'limit', type: 'string', label: 'Page size (max 100)' }], outputs: { videos: 'array', paging: 'object' } },
      { key: 'get_video', group: 'Videos', name: 'Get a Video', description: 'Read one video by its ID', inputs: [{ name: 'video_id', type: 'string', label: 'Video ID', required: true }], outputs: { video: 'object' } },
      { key: 'upload_video', group: 'Videos', name: 'Upload a Video', description: 'Publish a video to the Page from a public HTTPS video URL. Writes data — put a Human Approval step before this.', inputs: [{ name: 'file_url', type: 'string', label: 'Video URL (public HTTPS)', required: true }, { name: 'title', type: 'string', label: 'Title' }, { name: 'description', type: 'string', label: 'Description' }], outputs: { id: 'string' } },
      { key: 'update_video', group: 'Videos', name: 'Update a Video', description: 'Change the title or description of a video. Writes data — put a Human Approval step before this.', inputs: [{ name: 'video_id', type: 'string', label: 'Video ID', required: true }, { name: 'title', type: 'string', label: 'Title' }, { name: 'description', type: 'string', label: 'Description' }], outputs: { id: 'string', success: 'boolean' } },
      { key: 'delete_video', group: 'Videos', name: 'Delete a Video', description: 'Delete a video from the Page. Writes data — put a Human Approval step before this.', inputs: [{ name: 'video_id', type: 'string', label: 'Video ID', required: true }], outputs: { id: 'string', deleted: 'boolean' } },
      { key: 'list_photos', group: 'Photos', name: 'List Photos', description: 'List photos the Page uploaded', inputs: [{ name: 'limit', type: 'string', label: 'Page size (max 100)' }], outputs: { photos: 'array', paging: 'object' } },
      { key: 'get_photo', group: 'Photos', name: 'Get a Photo', description: 'Read one photo by its ID', inputs: [{ name: 'photo_id', type: 'string', label: 'Photo ID', required: true }], outputs: { photo: 'object' } },
      { key: 'upload_photo', group: 'Photos', name: 'Upload a Photo', description: 'Publish a photo to the Page from a public HTTPS image URL. Writes data — put a Human Approval step before this.', inputs: [{ name: 'photo_url', type: 'string', label: 'Photo URL (public HTTPS)', required: true }, { name: 'caption', type: 'string', label: 'Caption' }], outputs: { id: 'string', post_id: 'string' } },
      { key: 'delete_photo', group: 'Photos', name: 'Delete a Photo', description: 'Delete a photo from the Page. Writes data — put a Human Approval step before this.', inputs: [{ name: 'photo_id', type: 'string', label: 'Photo ID', required: true }], outputs: { id: 'string', deleted: 'boolean' } },
      { key: 'list_comments', group: 'Comments', name: 'List Comments', description: 'Read comments on a Facebook Page post', inputs: [{ name: 'post_id', type: 'string', label: 'Post ID', required: true }, { name: 'limit', type: 'string', label: 'Page size (max 100)' }], outputs: { comments: 'array', paging: 'object' } },
      { key: 'get_comment', group: 'Comments', name: 'Get a Comment', description: 'Read one comment by its ID', inputs: [{ name: 'comment_id', type: 'string', label: 'Comment ID', required: true }], outputs: { comment: 'object' } },
      { key: 'create_comment', group: 'Comments', name: 'Create a Comment', description: 'Comment on a post as the Page. Writes data — put a Human Approval step before this.', inputs: [{ name: 'post_id', type: 'string', label: 'Post ID', required: true }, { name: 'message', type: 'string', label: 'Comment text', required: true }], outputs: { id: 'string', comment: 'object' } },
      { key: 'reply_to_comment', group: 'Comments', name: 'Reply to a Comment', description: 'Publish a reply to a comment on a Facebook Page post. Writes data — put a Human Approval step before this.', inputs: [{ name: 'comment_id', type: 'string', label: 'Comment ID', required: true }, { name: 'message', type: 'string', label: 'Reply message', required: true }], outputs: { id: 'string', comment: 'object' } },
      { key: 'edit_comment', group: 'Comments', name: 'Edit a Comment', description: 'Change the text of a comment the Page wrote. Writes data — put a Human Approval step before this.', inputs: [{ name: 'comment_id', type: 'string', label: 'Comment ID', required: true }, { name: 'message', type: 'string', label: 'New text', required: true }], outputs: { id: 'string', success: 'boolean' } },
      { key: 'delete_comment', group: 'Comments', name: 'Delete a Comment', description: 'Delete a comment on a Page post. Writes data — put a Human Approval step before this.', inputs: [{ name: 'comment_id', type: 'string', label: 'Comment ID', required: true }], outputs: { id: 'string', deleted: 'boolean' } },
      { key: 'get_page', group: 'Page', name: 'Get a Page', description: 'Read the connected Facebook Page profile and public metrics', inputs: [], outputs: { page: 'object' } },
      { key: 'update_page', group: 'Page', name: 'Update Page Details', description: 'Change the Page about text, description, phone, email or website. Writes data — put a Human Approval step before this.', inputs: [{ name: 'about', type: 'string', label: 'About' }, { name: 'description', type: 'string', label: 'Description' }, { name: 'phone', type: 'string', label: 'Phone' }, { name: 'email', type: 'string', label: 'Email' }, { name: 'website', type: 'string', label: 'Website (https://)' }], outputs: { id: 'string', updated: 'array' } },
      { key: 'publish_reel', group: 'Other', name: 'Publish a Reel', description: 'Publish a Reel from a public HTTPS video URL (MP4, 9:16, 3 to 90 seconds). Meta allows 30 API-published Reels per 24 hours. Writes data — put a Human Approval step before this.', inputs: [{ name: 'file_url', type: 'string', label: 'Video URL (public HTTPS)', required: true }, { name: 'description', type: 'string', label: 'Description' }], outputs: { video_id: 'string', published: 'boolean' } },
    ],
    triggers: [
      { key: 'new_item', name: 'Watch Posts, Videos, Photos or Comments', description: 'Triggered when a new post, video, photo or comment appears on the Page. Choose which one to watch in the trigger settings.', outputs: { id: 'string', kind: 'string', text: 'string', createdTime: 'string', url: 'string', postId: 'string', fromName: 'string', fromId: 'string' } },
    ],
    inputFields: [{ name: 'page_id', type: 'string', label: 'Facebook Page ID', required: true }],
  },
  {
    key: 'facebook_messenger',
    name: 'Facebook Messenger',
    description: 'Reply to people who message your Facebook Page on Messenger, read who they are and mark conversations seen (Meta Graph API, Page access token)',
    category: 'messaging',
    logoUrl: '/integrations/facebook-messenger.svg',
    isPremium: false,
    authTypes: ['oauth2', 'bearer_token', 'api_key'],
    operations: [
      { key: 'send_message', name: 'Send Message', description: 'Send a text reply to a person who messaged your Facebook Page, inside the 24-hour reply window. Writes data — put a Human Approval step before this.', inputs: [{ name: 'recipient_id', type: 'string', label: 'Sender ID (PSID) from the incoming message', required: true }, { name: 'text', type: 'string', label: 'Message text (max 2000 characters)', required: true }], outputs: { recipient_id: 'string', message_id: 'string' } },
      { key: 'get_profile', name: 'Get Sender Profile', description: 'Read the name and profile picture of a person who messaged your Page', inputs: [{ name: 'user_id', type: 'string', label: 'Sender ID (PSID)', required: true }], outputs: { profile: 'object' } },
      { key: 'mark_seen', name: 'Mark Message Seen', description: 'Show the "seen" mark on the conversation', inputs: [{ name: 'recipient_id', type: 'string', label: 'Sender ID (PSID)', required: true }], outputs: { recipient_id: 'string', seen: 'boolean' } },
    ],
    triggers: [
      { key: 'new_message', name: 'Watch Messages', description: 'Triggered when a customer sends a new text message to your Facebook Page on Messenger. Messages the Page sent are ignored. No webhook set-up needed.', outputs: { id: 'string', kind: 'string', text: 'string', createdTime: 'string', postId: 'string', fromName: 'string', fromId: 'string' } },
    ],
    inputFields: [{ name: 'page_id', type: 'string', label: 'Facebook Page ID', required: true }],
  },
  {
    key: 'facebook_lead_ads',
    name: 'Facebook Lead Ads',
    description: 'Read Facebook lead-gen forms and leads via the Meta Graph API (Bearer access token + Page id)',
    category: 'lead_generation',
    logoUrl: '/integrations/facebook-lead-ads.svg',
    isPremium: false,
    authTypes: ['oauth2', 'bearer_token', 'api_key'],
    operations: [
      { key: 'get_lead', name: 'Get Lead', description: 'Get a single Facebook lead by id (includes the form answers)', inputs: [{ name: 'lead_id', type: 'string', label: 'Lead ID', required: true }], outputs: { lead: 'object' } },
      { key: 'list_leads', name: 'List Leads', description: 'List leads for a Facebook lead-gen form (max 100 per page)', inputs: [{ name: 'form_id', type: 'string', label: 'Lead-gen Form ID', required: true }, { name: 'limit', type: 'number', label: 'Page size (max 100)' }], outputs: { leads: 'array' } },
      { key: 'get_leadgen_form', name: 'Get Lead-Gen Form', description: 'Get a single Facebook lead-gen form by id', inputs: [{ name: 'form_id', type: 'string', label: 'Form ID', required: true }], outputs: { form: 'object' } },
      { key: 'list_leadgen_forms', name: 'List Lead-Gen Forms', description: 'List lead-gen forms for a Facebook Page (max 100 per page)', inputs: [{ name: 'page_id', type: 'string', label: 'Page ID', required: true }, { name: 'limit', type: 'number', label: 'Page size (max 100)' }], outputs: { forms: 'array' } },
    ],
    triggers: [
      { key: 'new_lead', name: 'New Lead', description: 'Triggered when a new lead is submitted to a Facebook lead-gen form', outputs: { id: 'string', created_time: 'string', field_data: 'array', form_id: 'string' } },
    ],
    inputFields: [{ name: 'page_id', type: 'string', label: 'Facebook Page ID' }],
  },
  {
    key: 'youtube',
    name: 'YouTube',
    description: 'Search YouTube videos, get video/channel info, and list your videos (reuses Google OAuth2 credential)',
    category: 'social',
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
    category: 'social',
    logoUrl: '/integrations/tiktok.svg',
    isPremium: false,
    authTypes: ['bearer_token', 'oauth2'],
    operations: [
      { key: 'list_videos', name: 'List Videos', description: 'List the user\'s TikTok videos (max 50 per page)', inputs: [{ name: 'max_count', type: 'number', label: 'Page size (max 50)' }], outputs: { videos: 'array', has_more: 'boolean', cursor: 'string' } },
      { key: 'get_video', name: 'Get Video', description: 'Get a single TikTok video by id', inputs: [{ name: 'video_id', type: 'string', label: 'Video ID', required: true }], outputs: { video: 'object' } },
      { key: 'get_user_info', name: 'Get User Info', description: 'Get the TikTok user info for the access token holder', inputs: [], outputs: { user: 'object' } },
      { key: 'publish_video', name: 'Publish Video', description: 'Publish a video to TikTok by URL pull. Requires video.publish permission and a verified source domain. Writes data — put a Human Approval step before this.', inputs: [{ name: 'video_url', type: 'string', label: 'Public HTTPS video URL', required: true }, { name: 'title', type: 'string', label: 'Caption/title (max 2200 characters)' }, { name: 'privacy_level', type: 'select', label: 'Privacy', options: ['PUBLIC_TO_EVERYONE', 'MUTUAL_FOLLOW_FRIENDS', 'FOLLOWER_OF_CREATOR', 'SELF_ONLY'] }, { name: 'disable_comment', type: 'boolean', label: 'Disable comments' }, { name: 'disable_duet', type: 'boolean', label: 'Disable duet' }, { name: 'disable_stitch', type: 'boolean', label: 'Disable stitch' }], outputs: { publish_id: 'string', upload_url: 'string', status: 'string' } },
      { key: 'get_publish_status', name: 'Get Publish Status', description: 'Check processing and publication status for a TikTok publish request', inputs: [{ name: 'publish_id', type: 'string', label: 'Publish ID', required: true }], outputs: { publish_id: 'string', status: 'string', fail_reason: 'string', publicaly_available_post_id: 'string' } },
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
    triggers: [
      { key: 'new_subscriber', name: 'New Subscriber', description: 'Triggered when a new subscriber joins the watched Mailchimp list', outputs: { id: 'string', emailAddress: 'string', listId: 'string', status: 'string', signupTimestamp: 'string', optinTimestamp: 'string', lastChanged: 'string', mergeFields: 'object' } },
    ],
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
    triggers: [
      { key: 'new_task', name: 'New Task', description: 'Triggered when a new task is created in the watched Asana project', outputs: { gid: 'string', name: 'string', completed: 'boolean', assigneeGid: 'string', dueOn: 'string', dueAt: 'string', modifiedAt: 'string', createdAt: 'string', projectGid: 'string' } },
    ],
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
    triggers: [
      { key: 'new_card', name: 'New Card', description: 'Triggered when a new card is created in the watched Trello list', outputs: { id: 'string', name: 'string', shortUrl: 'string', url: 'string', listId: 'string', boardId: 'string', due: 'string', closed: 'boolean' } },
    ],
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
    triggers: [
      { key: 'new_task', name: 'New Task', description: 'Triggered when a new task is created in the watched ClickUp list', outputs: { id: 'string', name: 'string', status: 'string', statusColor: 'string', dueDate: 'string', url: 'string', dateCreated: 'string' } },
    ],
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
    triggers: [
      { key: 'new_profile', name: 'New Profile', description: 'Triggered when a new profile is created in Klaviyo', outputs: { id: 'string', email: 'string', phone: 'string', firstName: 'string', lastName: 'string', organization: 'string', title: 'string', created: 'string' } },
    ],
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
      { key: 'create_webhook', name: 'Create Webhook', description: 'Create a repository webhook. Writes data — put a Human Approval step before this.', inputs: [{ name: 'owner', type: 'string', label: 'Owner', required: true }, { name: 'repo', type: 'string', label: 'Repo', required: true }, { name: 'callback_url', type: 'string', label: 'Callback URL', required: true }, { name: 'events', type: 'array', label: 'Events' }, { name: 'secret', type: 'string', label: 'Secret' }, { name: 'active', type: 'boolean', label: 'Active' }], outputs: { webhook: 'object' } },
      { key: 'list_pr_files', name: 'List Pull Request Files', description: 'List the files changed by a pull request, with their diffs', inputs: [{ name: 'owner', type: 'string', label: 'Owner', required: true }, { name: 'repo', type: 'string', label: 'Repo', required: true }, { name: 'number', type: 'number', label: 'PR number', required: true }, { name: 'max_files', type: 'number', label: 'Max files' }], outputs: { files: 'array', truncated: 'boolean' } },
      { key: 'create_pr_comment', name: 'Comment on Pull Request', description: 'Post a comment on a pull request. Writes data — put a Human Approval step before this.', inputs: [{ name: 'owner', type: 'string', label: 'Owner', required: true }, { name: 'repo', type: 'string', label: 'Repo', required: true }, { name: 'number', type: 'number', label: 'PR number', required: true }, { name: 'body', type: 'string', label: 'Comment text', required: true }], outputs: { comment: 'object' } },
      { key: 'get_file_contents', name: 'Get File Contents', description: 'Read file contents from a repository', inputs: [{ name: 'owner', type: 'string', label: 'Owner', required: true }, { name: 'repo', type: 'string', label: 'Repo', required: true }, { name: 'path', type: 'string', label: 'File path', required: true }, { name: 'ref', type: 'string', label: 'Ref (branch, tag or SHA)' }], outputs: { contents: 'string', encoding: 'string' } },
    ],
    triggers: [
      { key: 'push', name: 'Push Event', description: 'On push', outputs: { ref: 'string', commits: 'array' } },
      { key: 'pull_request', name: 'Pull Request', description: 'On PR events', outputs: { action: 'string', number: 'number', title: 'string' } },
      { key: 'new_issue', name: 'New Issue', description: 'Triggered when a new issue is opened in the watched repo (event-trigger node)', outputs: { number: 'number', title: 'string', userLogin: 'string', url: 'string', body: 'string' } },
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
      { key: 'list_objects', name: 'List Objects', description: 'List objects in a bucket with optional prefix', inputs: [{ name: 'bucket', type: 'string', label: 'Bucket', required: true }, { name: 'prefix', type: 'string', label: 'Prefix' }, { name: 'max_keys', type: 'number', label: 'Max keys' }, { name: 'region', type: 'string', label: 'Region' }], outputs: { objects: 'array', truncated: 'boolean' } },
      { key: 'delete_object', name: 'Delete Object', description: 'Delete an object from S3. Writes data — put a Human Approval step before this.', inputs: [{ name: 'bucket', type: 'string', label: 'Bucket', required: true }, { name: 'key', type: 'string', label: 'Key', required: true }, { name: 'region', type: 'string', label: 'Region' }], outputs: { deleted: 'boolean' } },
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
      { key: 'query', name: 'SOQL Query', description: 'Run SOQL or retrieve the next result batch using next_records_url returned by a previous query', inputs: [{ name: 'query', type: 'string', label: 'SOQL Query (omit when continuing)' }, { name: 'next_records_url', type: 'string', label: 'Next records URL from previous query (omit for first batch)' }], outputs: { records: 'array', totalSize: 'number', done: 'boolean', hasMore: 'boolean', nextRecordsUrl: 'string' } },
      { key: 'update_record', name: 'Update Record', description: 'Update record. Writes data — put a Human Approval step before this.', inputs: [{ name: 'object_type', type: 'string', label: 'Object Type', required: true }, { name: 'record_id', type: 'string', label: 'Record ID', required: true }, { name: 'fields', type: 'object', label: 'Fields', required: true }], outputs: { success: 'boolean' } },
      { key: 'create_record', name: 'Create Record', description: 'Create a new Salesforce record. Writes data — put a Human Approval step before this.', inputs: [{ name: 'object_type', type: 'string', label: 'Object Type', required: true }, { name: 'fields', type: 'object', label: 'Fields', required: true }], outputs: { id: 'string', success: 'boolean' } },
      { key: 'describe_object', name: 'Describe Object', description: 'Get metadata about a Salesforce object', inputs: [{ name: 'object_type', type: 'string', label: 'Object Type', required: true }], outputs: { metadata: 'object' } },
    ],
    triggers: [
      { key: 'new_lead', name: 'New Lead', description: 'Checks for new leads every few minutes and starts the workflow once per lead', outputs: { id: 'string', firstName: 'string', lastName: 'string', email: 'string', phone: 'string', company: 'string', leadSource: 'string', status: 'string', createdAt: 'string' } },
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
      { key: 'add_contact', name: 'Add Contact', description: 'Add a contact to SendGrid marketing contacts. Writes data — put a Human Approval step before this.', inputs: [{ name: 'email', type: 'string', label: 'Email', required: true }, { name: 'first_name', type: 'string', label: 'First Name' }, { name: 'last_name', type: 'string', label: 'Last Name' }, { name: 'list_ids', type: 'array', label: 'List IDs' }], outputs: { jobId: 'string', contacts: 'array' } },
    ],
    triggers: [],
    inputFields: [],
  },
  {
    key: 'teams',
    name: 'Microsoft Teams',
    description: 'Send messages and manage Microsoft Teams channels via the Graph API',
    category: 'messaging',
    logoUrl: '/integrations/teams.svg',
    isPremium: false,
    authTypes: ['oauth2', 'bearer_token'],
    operations: [
      { key: 'list_teams', name: 'List Teams', description: 'List Microsoft Teams teams the credential can see', inputs: [], outputs: { teams: 'array' } },
      { key: 'list_channels', name: 'List Channels', description: 'List channels in a team', inputs: [{ name: 'team_id', type: 'string', label: 'Team ID', required: true }], outputs: { channels: 'array' } },
      { key: 'send_message', name: 'Send Message', description: 'Post a message to a channel. Writes data — put a Human Approval step before this.', inputs: [{ name: 'team_id', type: 'string', label: 'Team ID', required: true }, { name: 'channel_id', type: 'string', label: 'Channel ID', required: true }, { name: 'body', type: 'string', label: 'Message body', required: true }, { name: 'subject', type: 'string', label: 'Subject (optional)' }], outputs: { id: 'string', message: 'object' } },
      { key: 'list_messages', name: 'List Messages', description: 'List recent messages from a channel', inputs: [{ name: 'team_id', type: 'string', label: 'Team ID', required: true }, { name: 'channel_id', type: 'string', label: 'Channel ID', required: true }, { name: 'limit', type: 'number', label: 'Limit (max 50)' }], outputs: { messages: 'array' } },
      { key: 'create_online_meeting', name: 'Create Online Meeting', description: 'Create a Teams online meeting. Writes data — put a Human Approval step before this.', inputs: [{ name: 'user_id', type: 'string', label: 'User ID or "me"' }, { name: 'subject', type: 'string', label: 'Subject', required: true }, { name: 'start', type: 'string', label: 'Start (ISO 8601)', required: true }, { name: 'end', type: 'string', label: 'End (ISO 8601)', required: true }, { name: 'timezone', type: 'string', label: 'Timezone (default UTC)' }], outputs: { id: 'string', joinUrl: 'string', meeting: 'object' } },
    ],
    triggers: [
      { key: 'new_message', name: 'New Channel Message', description: 'When a new message is posted to a channel', outputs: { body: 'string', channelId: 'string', teamId: 'string' } },
    ],
    inputFields: [],
  },
  {
    key: 'discord',
    name: 'Discord',
    description: 'Send messages and manage Discord servers with a bot',
    category: 'messaging',
    logoUrl: '/integrations/discord.svg',
    isPremium: false,
    authTypes: ['api_key'],
    operations: [
      { key: 'list_guilds', name: 'List Guilds', description: 'List Discord servers (guilds) the bot is in', inputs: [], outputs: { guilds: 'array' } },
      { key: 'list_channels', name: 'List Channels', description: 'List channels in a guild', inputs: [{ name: 'guild_id', type: 'string', label: 'Guild ID', required: true }], outputs: { channels: 'array' } },
      { key: 'send_message', name: 'Send Message', description: 'Send a text message. Writes data — put a Human Approval step before this.', inputs: [{ name: 'channel_id', type: 'string', label: 'Channel ID', required: true }, { name: 'content', type: 'string', label: 'Content', required: true }], outputs: { id: 'string', message: 'object' } },
      { key: 'list_messages', name: 'List Messages', description: 'List recent messages from a channel', inputs: [{ name: 'channel_id', type: 'string', label: 'Channel ID', required: true }, { name: 'limit', type: 'number', label: 'Limit (max 100)' }], outputs: { messages: 'array' } },
      { key: 'send_embed', name: 'Send Embed', description: 'Send a rich embed message. Writes data — put a Human Approval step before this.', inputs: [{ name: 'channel_id', type: 'string', label: 'Channel ID', required: true }, { name: 'title', type: 'string', label: 'Title', required: true }, { name: 'description', type: 'string', label: 'Description' }, { name: 'url', type: 'string', label: 'URL' }, { name: 'color', type: 'number', label: 'Color (decimal)' }], outputs: { id: 'string', message: 'object' } },
    ],
    triggers: [
      { key: 'new_message', name: 'New Message', description: 'Triggered when a new message is posted in the watched channel', outputs: { id: 'string', content: 'string', authorId: 'string', authorUsername: 'string', authorIsBot: 'boolean', channelId: 'string', timestamp: 'string', attachmentCount: 'number' } },
    ],
    inputFields: [],
  },
  {
    key: 'telegram',
    name: 'Telegram Bot',
    description: 'Send messages and manage chats via a Telegram Bot',
    category: 'messaging',
    logoUrl: '/integrations/telegram.svg',
    isPremium: false,
    authTypes: ['api_key'],
    operations: [
      { key: 'send_message', name: 'Send Message', description: 'Send a text message. Writes data — put a Human Approval step before this.', inputs: [{ name: 'chat_id', type: 'string', label: 'Chat ID', required: true }, { name: 'text', type: 'string', label: 'Text', required: true }, { name: 'parse_mode', type: 'select', label: 'Parse Mode', options: ['MarkdownV2', 'HTML'] }, { name: 'disable_preview', type: 'boolean', label: 'Disable web page preview' }], outputs: { message_id: 'number', message: 'object' } },
      { key: 'send_photo', name: 'Send Photo', description: 'Send a photo by URL or file_id. Writes data — put a Human Approval step before this.', inputs: [{ name: 'chat_id', type: 'string', label: 'Chat ID', required: true }, { name: 'photo', type: 'string', label: 'Photo (URL or file_id)', required: true }, { name: 'caption', type: 'string', label: 'Caption' }], outputs: { message_id: 'number', message: 'object' } },
      { key: 'get_updates', name: 'Get Updates', description: 'Poll for messages sent to the bot', inputs: [{ name: 'timeout', type: 'number', label: 'Long-polling timeout (max 50)' }, { name: 'offset', type: 'number', label: 'Offset' }, { name: 'limit', type: 'number', label: 'Limit (max 100)' }], outputs: { updates: 'array' } },
      { key: 'get_me', name: 'Get Bot Info', description: "Return the bot's identity", inputs: [], outputs: { bot: 'object' } },
      { key: 'send_document', name: 'Send Document', description: 'Send a file by URL or file_id. Writes data — put a Human Approval step before this.', inputs: [{ name: 'chat_id', type: 'string', label: 'Chat ID', required: true }, { name: 'document', type: 'string', label: 'Document (URL or file_id)', required: true }, { name: 'caption', type: 'string', label: 'Caption' }], outputs: { message_id: 'number', message: 'object' } },
    ],
    triggers: [
      { key: 'new_message', name: 'New Bot Message', description: 'When a user DMs or mentions the bot', outputs: { text: 'string', chatId: 'string', from: 'string' } },
    ],
    inputFields: [],
  },
  {
    key: 'google_drive',
    name: 'Google Drive',
    description: 'List, share, and create files in Google Drive',
    category: 'storage',
    logoUrl: '/integrations/google-drive.svg',
    isPremium: false,
    authTypes: ['oauth2'],
    operations: [
      { key: 'list_files', name: 'List Files', description: 'List files in the user\'s Drive', inputs: [{ name: 'page_size', type: 'number', label: 'Page size (max 1000)' }, { name: 'q', type: 'string', label: 'Query string (Drive query syntax)' }], outputs: { files: 'array' } },
      { key: 'get_file', name: 'Get File Metadata', description: 'Get metadata for a file by ID', inputs: [{ name: 'file_id', type: 'string', label: 'File ID', required: true }], outputs: { file: 'object' } },
      { key: 'download_file', name: 'Download File Content', description: 'Download the binary content of a file', inputs: [{ name: 'file_id', type: 'string', label: 'File ID', required: true }], outputs: { content: 'string', contentType: 'string', size: 'number' } },
      { key: 'create_folder', name: 'Create Folder', description: 'Create a folder. Writes data — put a Human Approval step before this.', inputs: [{ name: 'name', type: 'string', label: 'Folder name', required: true }, { name: 'parent_id', type: 'string', label: 'Parent folder ID (optional)' }], outputs: { id: 'string', file: 'object' } },
      { key: 'share_file', name: 'Share File', description: 'Create a permission (share) for a file. Writes data — put a Human Approval step before this.', inputs: [{ name: 'file_id', type: 'string', label: 'File ID', required: true }, { name: 'role', type: 'select', label: 'Role', options: ['reader', 'commenter', 'writer', 'owner'] }, { name: 'type', type: 'select', label: 'Permission type', options: ['user', 'group', 'domain', 'anyone'] }, { name: 'email_address', type: 'string', label: 'Email (for user/group)' }], outputs: { permission: 'object' } },
    ],
    triggers: [
      { key: 'new_file', name: 'New File', description: 'Checks for new files every few minutes (all folders, or one folder) and starts the workflow once per file', outputs: { id: 'string', name: 'string', mimeType: 'string', size: 'number', createdTime: 'string', webViewLink: 'string', folderId: 'string' } },
    ],
    inputFields: [],
  },
  {
    key: 'paypal',
    name: 'PayPal',
    description: 'Capture payments, create orders, and issue refunds on PayPal',
    category: 'ecommerce',
    logoUrl: '/integrations/paypal.svg',
    isPremium: false,
    authTypes: ['api_key'],
    operations: [
      { key: 'list_transactions', name: 'List Transactions', description: 'List recent PayPal transactions', inputs: [{ name: 'page_size', type: 'number', label: 'Page size (max 500)' }, { name: 'sandbox', type: 'boolean', label: 'Use sandbox endpoint' }], outputs: { transactions: 'array' } },
      { key: 'get_order', name: 'Get Order', description: 'Get a PayPal order by ID', inputs: [{ name: 'order_id', type: 'string', label: 'Order ID', required: true }, { name: 'sandbox', type: 'boolean', label: 'Use sandbox endpoint' }], outputs: { order: 'object' } },
      { key: 'create_order', name: 'Create Order', description: 'Create a PayPal order. Writes data — put a Human Approval step before this.', inputs: [{ name: 'amount', type: 'string', label: 'Amount', required: true }, { name: 'currency', type: 'string', label: 'Currency code (default USD)' }, { name: 'intent', type: 'select', label: 'Intent', options: ['CAPTURE', 'AUTHORIZE'] }, { name: 'description', type: 'string', label: 'Description' }, { name: 'sandbox', type: 'boolean', label: 'Use sandbox endpoint' }], outputs: { id: 'string', order: 'object' } },
      { key: 'capture_order', name: 'Capture Order', description: 'Capture an approved order. Writes data — put a Human Approval step before this.', inputs: [{ name: 'order_id', type: 'string', label: 'Order ID', required: true }, { name: 'sandbox', type: 'boolean', label: 'Use sandbox endpoint' }], outputs: { id: 'string', capture: 'object' } },
      { key: 'refund_payment', name: 'Refund Payment', description: 'Refund a captured payment. Writes data — put a Human Approval step before this.', inputs: [{ name: 'capture_id', type: 'string', label: 'Capture ID', required: true }, { name: 'amount', type: 'string', label: 'Amount (optional — empty = full)' }, { name: 'currency', type: 'string', label: 'Currency (default USD)' }, { name: 'sandbox', type: 'boolean', label: 'Use sandbox endpoint' }], outputs: { id: 'string', refund: 'object' } },
      { key: 'list_invoices', name: 'List Invoices', description: 'List PayPal invoices', inputs: [{ name: 'page_size', type: 'number', label: 'Page size (max 100)' }, { name: 'sandbox', type: 'boolean', label: 'Use sandbox endpoint' }], outputs: { invoices: 'array' } },
    ],
    triggers: [],
    inputFields: [
      { name: 'clientId', type: 'string', label: 'PayPal Client ID', required: true, description: 'From your PayPal REST app dashboard (live or sandbox)' },
      { name: 'clientSecret', type: 'string', label: 'PayPal Client Secret', required: true, description: 'From your PayPal REST app dashboard (live or sandbox)' },
    ],
  },
  {
    key: 'activecampaign',
    name: 'ActiveCampaign',
    description: 'Sync contacts, lists, and subscriptions with ActiveCampaign',
    category: 'marketing',
    logoUrl: '/integrations/activecampaign.svg',
    isPremium: false,
    authTypes: ['api_key'],
    operations: [
      { key: 'list_contacts', name: 'List Contacts', description: 'List ActiveCampaign contacts', inputs: [{ name: 'limit', type: 'number', label: 'Limit (max 100)' }], outputs: { contacts: 'array' } },
      { key: 'create_contact', name: 'Create Contact', description: 'Create a contact. Writes data — put a Human Approval step before this.', inputs: [{ name: 'email', type: 'string', label: 'Email', required: true }, { name: 'first_name', type: 'string', label: 'First name' }, { name: 'last_name', type: 'string', label: 'Last name' }, { name: 'phone', type: 'string', label: 'Phone' }], outputs: { contact: 'object' } },
      { key: 'list_lists', name: 'List Lists', description: 'List ActiveCampaign marketing lists', inputs: [], outputs: { lists: 'array' } },
      { key: 'add_contact_to_list', name: 'Add Contact to List', description: 'Subscribe a contact to a list. Writes data — put a Human Approval step before this.', inputs: [{ name: 'list_id', type: 'string', label: 'List ID', required: true }, { name: 'contact_id', type: 'string', label: 'Contact ID', required: true }], outputs: { subscription: 'object' } },
      { key: 'update_contact', name: 'Update Contact', description: 'Update a contact. Writes data — put a Human Approval step before this.', inputs: [{ name: 'contact_id', type: 'string', label: 'Contact ID', required: true }, { name: 'email', type: 'string', label: 'Email' }, { name: 'first_name', type: 'string', label: 'First name' }, { name: 'last_name', type: 'string', label: 'Last name' }, { name: 'phone', type: 'string', label: 'Phone' }], outputs: { contact: 'object' } },
    ],
    triggers: [
      { key: 'new_contact', name: 'New Contact', description: 'Checks for new contacts every few minutes and starts the workflow once per contact', outputs: { id: 'string', email: 'string', firstName: 'string', lastName: 'string', phone: 'string', createdAt: 'string' } },
    ],
    inputFields: [{ name: 'account', type: 'string', label: 'Account name (subdomain)', required: true, description: 'Used to build the API URL https://<account>.api-us1.com' }],
  },
  {
    key: 'convertkit',
    name: 'ConvertKit',
    description: 'Manage ConvertKit (Kit) subscribers, forms, tags, and broadcasts',
    category: 'marketing',
    logoUrl: '/integrations/convertkit.svg',
    isPremium: false,
    authTypes: ['api_key'],
    operations: [
      { key: 'list_subscribers', name: 'List Subscribers', description: 'List ConvertKit subscribers', inputs: [{ name: 'page', type: 'number', label: 'Page' }], outputs: { subscribers: 'array' } },
      { key: 'add_subscriber', name: 'Add Subscriber', description: 'Add a subscriber to a form. Writes data — put a Human Approval step before this.', inputs: [{ name: 'form_id', type: 'string', label: 'Form ID', required: true }, { name: 'email', type: 'string', label: 'Email', required: true }, { name: 'first_name', type: 'string', label: 'First name' }, { name: 'fields', type: 'object', label: 'Custom fields (JSON)' }], outputs: { subscription: 'object' } },
      { key: 'list_forms', name: 'List Forms', description: 'List ConvertKit forms', inputs: [], outputs: { forms: 'array' } },
      { key: 'list_tags', name: 'List Tags', description: 'List ConvertKit tags', inputs: [], outputs: { tags: 'array' } },
      { key: 'add_tag', name: 'Add Tag to Subscriber', description: 'Tag a subscriber. Writes data — put a Human Approval step before this.', inputs: [{ name: 'tag_id', type: 'string', label: 'Tag ID', required: true }, { name: 'email', type: 'string', label: 'Email', required: true }], outputs: { subscription: 'object' } },
      { key: 'send_broadcast', name: 'Send Broadcast', description: 'Send a broadcast email. Writes data — put a Human Approval step before this.', inputs: [{ name: 'subject', type: 'string', label: 'Subject', required: true }, { name: 'content', type: 'string', label: 'Email content (HTML)', required: true }, { name: 'subscriber_ids', type: 'string', label: 'Subscriber IDs (comma-separated)' }], outputs: { broadcast: 'object' } },
    ],
    triggers: [
      { key: 'new_subscriber', name: 'New Subscriber', description: 'Triggered when a new subscriber is added in ConvertKit', outputs: { id: 'number', emailAddress: 'string', firstName: 'string', state: 'string', signupTime: 'string' } },
    ],
    inputFields: [],
  },
  {
    key: 'razorpay',
    name: 'Razorpay',
    description: 'Capture payments, create orders, issue refunds, and manage contacts on Razorpay',
    category: 'ecommerce',
    logoUrl: '/integrations/razorpay.svg',
    isPremium: false,
    authTypes: ['api_key'],
    operations: [
      { key: 'list_payments', name: 'List Payments', description: 'List recent Razorpay payments', inputs: [{ name: 'count', type: 'number', label: 'Count (max 100)' }], outputs: { payments: 'array' } },
      { key: 'get_payment', name: 'Get Payment', description: 'Get a Razorpay payment by ID', inputs: [{ name: 'payment_id', type: 'string', label: 'Payment ID', required: true }], outputs: { payment: 'object' } },
      { key: 'capture_payment', name: 'Capture Payment', description: 'Capture an authorized payment. Writes data — put a Human Approval step before this.', inputs: [{ name: 'payment_id', type: 'string', label: 'Payment ID', required: true }, { name: 'amount', type: 'string', label: 'Amount (in paise)', required: true }, { name: 'currency', type: 'string', label: 'Currency (default INR)' }], outputs: { payment: 'object' } },
      { key: 'refund_payment', name: 'Refund Payment', description: 'Issue a full refund when amount is omitted, or a partial refund when amount is supplied. Writes data — put a Human Approval step before this.', inputs: [{ name: 'payment_id', type: 'string', label: 'Payment ID', required: true }, { name: 'amount', type: 'number', label: 'Partial refund amount (positive currency minor units; omit for full refund)' }, { name: 'notes', type: 'object', label: 'Notes (JSON)' }], outputs: { refund: 'object' } },
      { key: 'create_order', name: 'Create Order', description: 'Create a Razorpay order. Writes data — put a Human Approval step before this.', inputs: [{ name: 'amount', type: 'number', label: 'Amount (in paise)', required: true }, { name: 'currency', type: 'string', label: 'Currency (default INR)' }, { name: 'receipt', type: 'string', label: 'Receipt (optional)' }], outputs: { order: 'object' } },
      { key: 'create_contact', name: 'Create Contact', description: 'Create a contact for payouts. Writes data — put a Human Approval step before this.', inputs: [{ name: 'name', type: 'string', label: 'Name', required: true }, { name: 'email', type: 'string', label: 'Email', required: true }, { name: 'type', type: 'select', label: 'Type', options: ['employee', 'vendor', 'self'] }, { name: 'contact', type: 'string', label: 'Phone number' }], outputs: { contact: 'object' } },
    ],
    triggers: [
      { key: 'new_transaction', name: 'New Captured Payment', description: 'Checks for captured payments every few minutes and starts the workflow once per payment. Payments authorised first and captured by hand later are not picked up', outputs: { id: 'string', amount: 'number', amountDecimal: 'string', currency: 'string', method: 'string', orderId: 'string', email: 'string', contact: 'string', description: 'string', notes: 'object', paidAt: 'string' } },
    ],
    inputFields: [{ name: 'key_secret', type: 'string', label: 'Razorpay Key Secret', required: true }],
  },
  {
    key: 'monnify',
    name: 'Monnify',
    description: 'Take payments, create customer bank accounts, and check Nigerian bank accounts with Monnify',
    category: 'ecommerce',
    logoUrl: '/integrations/monnify.svg',
    isPremium: false,
    authTypes: ['api_key'],
    operations: [
      { key: 'get_transaction', name: 'Get Transaction', description: 'Check a Monnify payment by its transaction reference (the MNFY|… value)', inputs: [{ name: 'transaction_reference', type: 'string', label: 'Transaction reference', required: true }, { name: 'sandbox', type: 'boolean', label: 'Use the Monnify test environment' }], outputs: { payment: 'object' } },
      { key: 'find_transaction', name: 'Find Transaction by Payment Reference', description: 'Check a Monnify payment using the payment reference you set when you created it', inputs: [{ name: 'payment_reference', type: 'string', label: 'Payment reference', required: true }, { name: 'sandbox', type: 'boolean', label: 'Use the Monnify test environment' }], outputs: { payment: 'object' } },
      { key: 'create_payment_link', name: 'Create Payment Link', description: 'Start a Monnify checkout and get a link the customer can pay on. Writes data — put a Human Approval step before this.', inputs: [{ name: 'amount', type: 'number', label: 'Amount (₦)', required: true }, { name: 'payment_reference', type: 'string', label: 'Your unique payment reference', required: true }, { name: 'customer_email', type: 'string', label: 'Customer email', required: true }, { name: 'customer_name', type: 'string', label: 'Customer name' }, { name: 'description', type: 'string', label: 'What the payment is for' }, { name: 'currency', type: 'string', label: 'Currency (default NGN)' }, { name: 'redirect_url', type: 'string', label: 'Page to return to after paying (https)' }, { name: 'contract_code', type: 'string', label: 'Contract code (if not set on the connection)' }, { name: 'sandbox', type: 'boolean', label: 'Use the Monnify test environment' }], outputs: { checkoutUrl: 'string', transactionReference: 'string' } },
      { key: 'create_reserved_account', name: 'Create Reserved Account', description: 'Create a dedicated bank account number for a customer (needs their BVN or NIN). Writes data — put a Human Approval step before this.', inputs: [{ name: 'account_reference', type: 'string', label: 'Your unique account reference', required: true }, { name: 'customer_email', type: 'string', label: 'Customer email', required: true }, { name: 'customer_name', type: 'string', label: 'Customer name' }, { name: 'customer_bvn', type: 'string', label: 'Customer BVN (11 digits)' }, { name: 'customer_nin', type: 'string', label: 'Customer NIN (11 digits)' }, { name: 'contract_code', type: 'string', label: 'Contract code (if not set on the connection)' }, { name: 'sandbox', type: 'boolean', label: 'Use the Monnify test environment' }], outputs: { account: 'object' } },
      { key: 'get_reserved_account', name: 'Get Reserved Account', description: 'Get a customer’s reserved account details by your account reference', inputs: [{ name: 'account_reference', type: 'string', label: 'Account reference', required: true }, { name: 'sandbox', type: 'boolean', label: 'Use the Monnify test environment' }], outputs: { account: 'object' } },
      { key: 'get_account_name', name: 'Validate Bank Account', description: 'Look up the account name for a Nigerian bank account number and bank code', inputs: [{ name: 'account_number', type: 'string', label: 'Account number (10 digits)', required: true }, { name: 'bank_code', type: 'string', label: 'Bank code', required: true }, { name: 'sandbox', type: 'boolean', label: 'Use the Monnify test environment' }], outputs: { account: 'object' } },
      { key: 'get_wallet_balance', name: 'Get Wallet Balance', description: 'Get the balance of your Monnify wallet', inputs: [{ name: 'wallet_account_number', type: 'string', label: 'Wallet account number', required: true }, { name: 'sandbox', type: 'boolean', label: 'Use the Monnify test environment' }], outputs: { balance: 'object' } },
    ],
    triggers: [],
    inputFields: [
      { name: 'secret_key', type: 'string', label: 'Monnify Secret Key', required: true, description: 'From Monnify dashboard → Developer. The API key goes in the main key field.' },
      { name: 'contract_code', type: 'string', label: 'Monnify Contract Code', description: 'From Monnify dashboard → Developer. Needed to take payments and create reserved accounts.' },
    ],
  },
  {
    key: 'square',
    name: 'Square',
    description: 'List payments and orders, create customers, and issue refunds on Square',
    category: 'ecommerce',
    logoUrl: '/integrations/square.svg',
    isPremium: false,
    authTypes: ['oauth2', 'api_key'],
    operations: [
      { key: 'list_payments', name: 'List Payments', description: 'List recent Square payments', inputs: [], outputs: { payments: 'array' } },
      { key: 'get_payment', name: 'Get Payment', description: 'Get a Square payment by ID', inputs: [{ name: 'payment_id', type: 'string', label: 'Payment ID', required: true }], outputs: { payment: 'object' } },
      { key: 'list_orders', name: 'List Orders', description: 'List Square orders for a location', inputs: [{ name: 'location_id', type: 'string', label: 'Location ID', required: true }, { name: 'limit', type: 'number', label: 'Limit (max 100)' }], outputs: { orders: 'array' } },
      { key: 'create_order', name: 'Create Order', description: 'Create a Square order. Writes data — put a Human Approval step before this.', inputs: [{ name: 'location_id', type: 'string', label: 'Location ID', required: true }, { name: 'line_items', type: 'array', label: 'Line items array', required: true }], outputs: { order: 'object' } },
      { key: 'list_customers', name: 'List Customers', description: 'List Square customers', inputs: [], outputs: { customers: 'array' } },
      { key: 'create_customer', name: 'Create Customer', description: 'Create a Square customer. Writes data — put a Human Approval step before this.', inputs: [{ name: 'given_name', type: 'string', label: 'First name' }, { name: 'family_name', type: 'string', label: 'Last name' }, { name: 'email_address', type: 'string', label: 'Email' }, { name: 'phone_number', type: 'string', label: 'Phone' }], outputs: { customer: 'object' } },
      { key: 'refund_payment', name: 'Refund Payment', description: 'Refund a Square payment. Writes data — put a Human Approval step before this.', inputs: [{ name: 'payment_id', type: 'string', label: 'Payment ID', required: true }, { name: 'amount', type: 'number', label: 'Amount', required: true }, { name: 'currency', type: 'string', label: 'Currency (default USD)' }], outputs: { refund: 'object' } },
    ],
    triggers: [
      { key: 'new_transaction', name: 'New Payment', description: 'Checks for completed payments every few minutes and starts the workflow once per payment. Payments that are authorised first and completed later are not picked up', outputs: { id: 'string', amount: 'number', amountDecimal: 'string', currency: 'string', status: 'string', sourceType: 'string', orderId: 'string', locationId: 'string', customerId: 'string', buyerEmail: 'string', receiptUrl: 'string', createdAt: 'string' } },
    ],
    inputFields: [],
  },
  {
    key: 'woocommerce',
    name: 'WooCommerce',
    description: 'List and update WooCommerce orders, products, and customers',
    category: 'ecommerce',
    logoUrl: '/integrations/woocommerce.svg',
    isPremium: false,
    authTypes: ['basic_auth'],
    operations: [
      { key: 'list_orders', name: 'List Orders', description: 'List WooCommerce orders', inputs: [{ name: 'per_page', type: 'number', label: 'Per page (max 100)' }], outputs: { orders: 'array' } },
      { key: 'get_order', name: 'Get Order', description: 'Get a WooCommerce order by ID', inputs: [{ name: 'order_id', type: 'string', label: 'Order ID', required: true }], outputs: { order: 'object' } },
      { key: 'update_order', name: 'Update Order', description: 'Update a WooCommerce order status. Writes data — put a Human Approval step before this.', inputs: [{ name: 'order_id', type: 'string', label: 'Order ID', required: true }, { name: 'status', type: 'select', label: 'Status', options: ['pending', 'processing', 'on-hold', 'completed', 'cancelled', 'refunded', 'failed'] }, { name: 'note', type: 'string', label: 'Customer note' }], outputs: { order: 'object' } },
      { key: 'list_products', name: 'List Products', description: 'List WooCommerce products', inputs: [{ name: 'per_page', type: 'number', label: 'Per page (max 100)' }], outputs: { products: 'array' } },
      { key: 'list_customers', name: 'List Customers', description: 'List WooCommerce customers', inputs: [{ name: 'per_page', type: 'number', label: 'Per page (max 100)' }], outputs: { customers: 'array' } },
      { key: 'create_product', name: 'Create Product', description: 'Create a WooCommerce product. Writes data — put a Human Approval step before this.', inputs: [{ name: 'name', type: 'string', label: 'Name', required: true }, { name: 'type', type: 'select', label: 'Type', options: ['simple', 'grouped', 'external', 'variable'] }, { name: 'regular_price', type: 'string', label: 'Regular price' }, { name: 'description', type: 'string', label: 'Description' }], outputs: { product: 'object' } },
    ],
    triggers: [
      { key: 'new_order', name: 'New Order', description: 'Triggered when a new order is placed in the WooCommerce shop', outputs: { id: 'number', status: 'string', total: 'string', currency: 'string', customerId: 'number', customerEmail: 'string', customerName: 'string', paymentMethod: 'string', paymentMethodTitle: 'string', dateCreated: 'string' } },
    ],
    inputFields: [{ name: 'shop', type: 'string', label: 'Store URL', required: true, description: 'Your WooCommerce store base URL, e.g. https://shop.example.com' }],
  },
  {
    key: 'pipedrive',
    name: 'Pipedrive',
    description: 'List and create Pipedrive deals, persons, and activities',
    category: 'crm',
    logoUrl: '/integrations/pipedrive.svg',
    isPremium: false,
    authTypes: ['api_key'],
    operations: [
      { key: 'list_deals', name: 'List Deals', description: 'List Pipedrive deals', inputs: [{ name: 'limit', type: 'number', label: 'Limit (max 500)' }], outputs: { deals: 'array' } },
      { key: 'get_deal', name: 'Get Deal', description: 'Get a Pipedrive deal by ID', inputs: [{ name: 'deal_id', type: 'string', label: 'Deal ID', required: true }], outputs: { deal: 'object' } },
      { key: 'create_deal', name: 'Create Deal', description: 'Create a Pipedrive deal. Writes data — put a Human Approval step before this.', inputs: [{ name: 'title', type: 'string', label: 'Title', required: true }, { name: 'value', type: 'string', label: 'Value' }, { name: 'currency', type: 'string', label: 'Currency' }, { name: 'person_id', type: 'string', label: 'Person ID' }, { name: 'org_id', type: 'string', label: 'Organization ID' }, { name: 'stage_id', type: 'string', label: 'Stage ID' }], outputs: { deal: 'object' } },
      { key: 'update_deal', name: 'Update Deal', description: 'Update a Pipedrive deal. Writes data — put a Human Approval step before this.', inputs: [{ name: 'deal_id', type: 'string', label: 'Deal ID', required: true }, { name: 'title', type: 'string', label: 'Title' }, { name: 'value', type: 'string', label: 'Value' }, { name: 'stage_id', type: 'string', label: 'Stage ID' }, { name: 'status', type: 'select', label: 'Status', options: ['open', 'won', 'lost'] }], outputs: { deal: 'object' } },
      { key: 'list_persons', name: 'List Persons', description: 'List Pipedrive persons (contacts)', inputs: [{ name: 'limit', type: 'number', label: 'Limit (max 500)' }], outputs: { persons: 'array' } },
      { key: 'create_person', name: 'Create Person', description: 'Create a Pipedrive person. Writes data — put a Human Approval step before this.', inputs: [{ name: 'name', type: 'string', label: 'Name', required: true }, { name: 'email', type: 'string', label: 'Email' }, { name: 'phone', type: 'string', label: 'Phone' }, { name: 'org_id', type: 'string', label: 'Organization ID' }], outputs: { person: 'object' } },
      { key: 'list_activities', name: 'List Activities', description: 'List Pipedrive activities', inputs: [{ name: 'limit', type: 'number', label: 'Limit (max 500)' }], outputs: { activities: 'array' } },
    ],
    triggers: [
      { key: 'new_deal', name: 'New Deal', description: 'Triggered when a new deal is created in Pipedrive', outputs: { id: 'string', title: 'string', value: 'number', currency: 'string', status: 'string', personId: 'string', orgId: 'string', stageId: 'string', addTime: 'string' } },
    ],
    inputFields: [],
  },
  {
    key: 'zoho_crm',
    name: 'Zoho CRM',
    description: 'List, create, and update Zoho CRM leads, contacts, and deals',
    category: 'crm',
    logoUrl: '/integrations/zoho-crm.svg',
    isPremium: false,
    authTypes: ['oauth2'],
    operations: [
      { key: 'list_leads', name: 'List Leads', description: 'List Zoho CRM leads', inputs: [{ name: 'per_page', type: 'number', label: 'Per page (max 200)' }], outputs: { leads: 'array' } },
      { key: 'get_lead', name: 'Get Lead', description: 'Get a Zoho CRM lead by ID', inputs: [{ name: 'lead_id', type: 'string', label: 'Lead ID', required: true }], outputs: { lead: 'object' } },
      { key: 'create_lead', name: 'Create Lead', description: 'Create a Zoho CRM lead. Writes data — put a Human Approval step before this.', inputs: [{ name: 'last_name', type: 'string', label: 'Last Name', required: true }, { name: 'first_name', type: 'string', label: 'First Name' }, { name: 'email', type: 'string', label: 'Email' }, { name: 'phone', type: 'string', label: 'Phone' }, { name: 'company', type: 'string', label: 'Company' }], outputs: { lead: 'object' } },
      { key: 'list_contacts', name: 'List Contacts', description: 'List Zoho CRM contacts', inputs: [{ name: 'per_page', type: 'number', label: 'Per page (max 200)' }], outputs: { contacts: 'array' } },
      { key: 'list_deals', name: 'List Deals', description: 'List Zoho CRM deals', inputs: [{ name: 'per_page', type: 'number', label: 'Per page (max 200)' }], outputs: { deals: 'array' } },
      { key: 'update_lead', name: 'Update Lead', description: 'Update a Zoho CRM lead. Writes data — put a Human Approval step before this.', inputs: [{ name: 'lead_id', type: 'string', label: 'Lead ID', required: true }, { name: 'first_name', type: 'string', label: 'First Name' }, { name: 'last_name', type: 'string', label: 'Last Name' }, { name: 'email', type: 'string', label: 'Email' }, { name: 'phone', type: 'string', label: 'Phone' }, { name: 'company', type: 'string', label: 'Company' }], outputs: { lead: 'object' } },
    ],
    triggers: [
      { key: 'new_lead', name: 'New Lead', description: 'Checks for new leads every few minutes and starts the workflow once per lead', outputs: { id: 'string', firstName: 'string', lastName: 'string', email: 'string', phone: 'string', company: 'string', leadSource: 'string', leadStatus: 'string', owner: 'string', createdAt: 'string' } },
    ],
    inputFields: [{ name: 'region', type: 'select', label: 'Data Center', options: ['com', 'eu', 'in', 'au', 'sa'] }],
  },
  {
    key: 'intercom',
    name: 'Intercom',
    description: 'List and create Intercom contacts, send messages and view conversations',
    category: 'crm',
    logoUrl: '/integrations/intercom.svg',
    isPremium: false,
    authTypes: ['oauth2', 'api_key'],
    operations: [
      { key: 'list_contacts', name: 'List Contacts', description: 'List Intercom contacts', inputs: [{ name: 'per_page', type: 'number', label: 'Per page (max 60)' }], outputs: { contacts: 'array' } },
      { key: 'get_contact', name: 'Get Contact', description: 'Get an Intercom contact by ID', inputs: [{ name: 'contact_id', type: 'string', label: 'Contact ID', required: true }], outputs: { contact: 'object' } },
      { key: 'create_contact', name: 'Create Contact', description: 'Create an Intercom contact. Writes data — put a Human Approval step before this.', inputs: [{ name: 'email', type: 'string', label: 'Email', required: true }, { name: 'name', type: 'string', label: 'Name' }, { name: 'phone', type: 'string', label: 'Phone' }, { name: 'role', type: 'select', label: 'Role', options: ['user', 'lead', 'visitor'] }], outputs: { contact: 'object' } },
      { key: 'list_conversations', name: 'List Conversations', description: 'List Intercom conversations', inputs: [{ name: 'per_page', type: 'number', label: 'Per page (max 60)' }], outputs: { conversations: 'array' } },
      { key: 'send_message', name: 'Send Message', description: 'Send a message to a contact. Writes data — put a Human Approval step before this.', inputs: [{ name: 'contact_id', type: 'string', label: 'Contact ID', required: true }, { name: 'admin_id', type: 'string', label: 'Admin (sender) ID', required: true }, { name: 'body', type: 'string', label: 'Message body', required: true }, { name: 'conversation_id', type: 'string', label: 'Conversation ID (optional)' }], outputs: { message: 'object' } },
      { key: 'list_companies', name: 'List Companies', description: 'List Intercom companies', inputs: [], outputs: { companies: 'array' } },
    ],
    triggers: [
      { key: 'new_conversation', name: 'New Conversation', description: 'Triggered when a new conversation is started in Intercom', outputs: { id: 'string', state: 'string', createdAt: 'number', updatedAt: 'number', contactId: 'string', sourceType: 'string', channel: 'string' } },
    ],
    inputFields: [],
  },
  {
    key: 'sentry',
    name: 'Sentry',
    description: 'List Sentry projects, issues, releases; resolve issues',
    category: 'developer',
    logoUrl: '/integrations/sentry.svg',
    isPremium: false,
    authTypes: ['api_key'],
    operations: [
      { key: 'list_organizations', name: 'List Organizations', description: 'List Sentry organizations accessible to the token', inputs: [], outputs: { organizations: 'array' } },
      { key: 'list_projects', name: 'List Projects', description: 'List Sentry projects for an organization', inputs: [{ name: 'organization_slug', type: 'string', label: 'Organization slug', required: true }], outputs: { projects: 'array' } },
      { key: 'list_issues', name: 'List Issues', description: 'List Sentry issues for an organization', inputs: [{ name: 'organization_slug', type: 'string', label: 'Organization slug', required: true }, { name: 'query', type: 'string', label: 'Query string' }, { name: 'sort', type: 'string', label: 'Sort' }], outputs: { issues: 'array' } },
      { key: 'get_issue', name: 'Get Issue', description: 'Get a Sentry issue by ID', inputs: [{ name: 'issue_id', type: 'string', label: 'Issue ID', required: true }], outputs: { issue: 'object' } },
      { key: 'resolve_issue', name: 'Resolve Issue', description: 'Mark an issue as resolved. Writes data — put a Human Approval step before this.', inputs: [{ name: 'issue_id', type: 'string', label: 'Issue ID', required: true }], outputs: { issue: 'object' } },
      { key: 'create_release', name: 'Create Release', description: 'Create a Sentry release. Writes data — put a Human Approval step before this.', inputs: [{ name: 'organization_slug', type: 'string', label: 'Organization slug', required: true }, { name: 'version', type: 'string', label: 'Version', required: true }, { name: 'projects', type: 'array', label: 'Projects array' }, { name: 'url', type: 'string', label: 'URL (optional)' }], outputs: { release: 'object' } },
    ],
    triggers: [
      { key: 'new_unresolved_issue', name: 'New Unresolved Issue', description: 'Triggered when a new unresolved issue appears in the Sentry project', outputs: { id: 'string', shortId: 'string', title: 'string', permalink: 'string', level: 'string', status: 'string', firstSeen: 'string', lastSeen: 'string', count: 'number', projectSlug: 'string' } },
    ],
    inputFields: [],
  },
  {
    key: 'twilio_voice',
    name: 'Twilio Voice',
    description: 'Make outbound Twilio voice calls, list recordings and conferences',
    category: 'communication',
    logoUrl: '/integrations/twilio.svg',
    isPremium: false,
    authTypes: ['basic_auth'],
    operations: [
      { key: 'list_calls', name: 'List Calls', description: 'List recent Twilio voice calls', inputs: [{ name: 'limit', type: 'number', label: 'Limit (max 1000)' }], outputs: { calls: 'array' } },
      { key: 'get_call', name: 'Get Call', description: 'Get a Twilio voice call by SID', inputs: [{ name: 'call_sid', type: 'string', label: 'Call SID', required: true }], outputs: { call: 'object' } },
      { key: 'make_call', name: 'Make Call', description: 'Place an outbound voice call. Writes data — put a Human Approval step before this.', inputs: [{ name: 'to', type: 'string', label: 'To (E.164)', required: true }, { name: 'from', type: 'string', label: 'From (verified Twilio number)', required: true }, { name: 'url', type: 'string', label: 'TwiML flow URL' }, { name: 'twiml', type: 'string', label: 'Inline TwiML (alternative to URL)' }, { name: 'timeout', type: 'number', label: 'Timeout (seconds)' }], outputs: { call: 'object' } },
      { key: 'end_call', name: 'End Call', description: 'Hang up an in-progress call. Writes data — put a Human Approval step before this.', inputs: [{ name: 'call_sid', type: 'string', label: 'Call SID', required: true }], outputs: { call: 'object' } },
      { key: 'list_recordings', name: 'List Recordings', description: 'List Twilio voice call recordings', inputs: [{ name: 'limit', type: 'number', label: 'Limit (max 1000)' }], outputs: { recordings: 'array' } },
      { key: 'list_conferences', name: 'List Conferences', description: 'List Twilio conferences', inputs: [], outputs: { conferences: 'array' } },
    ],
    triggers: [],
    inputFields: [],
  },
  {
    key: 'basecamp',
    name: 'Basecamp',
    description: 'List Basecamp projects, manage to-dos and messages',
    category: 'productivity',
    logoUrl: '/integrations/basecamp.svg',
    isPremium: false,
    authTypes: ['oauth2'],
    operations: [
      { key: 'list_projects', name: 'List Projects', description: 'List Basecamp projects', inputs: [], outputs: { projects: 'array' } },
      { key: 'list_todos', name: 'List To-Dos', description: 'List to-dos in a Basecamp to-do list', inputs: [{ name: 'project_id', type: 'string', label: 'Project ID', required: true }, { name: 'todolist_id', type: 'string', label: 'To-do list ID', required: true }], outputs: { todos: 'array' } },
      { key: 'create_todo', name: 'Create To-Do', description: 'Create a to-do. Writes data — put a Human Approval step before this.', inputs: [{ name: 'project_id', type: 'string', label: 'Project ID', required: true }, { name: 'todolist_id', type: 'string', label: 'To-do list ID', required: true }, { name: 'content', type: 'string', label: 'Content', required: true }, { name: 'description', type: 'string', label: 'Description (HTML)' }, { name: 'assignee_ids', type: 'array', label: 'Assignee IDs' }, { name: 'due_on', type: 'string', label: 'Due date (YYYY-MM-DD)' }], outputs: { todo: 'object' } },
      { key: 'complete_todo', name: 'Complete To-Do', description: 'Mark a to-do as complete. Writes data — put a Human Approval step before this.', inputs: [{ name: 'project_id', type: 'string', label: 'Project ID', required: true }, { name: 'todo_id', type: 'string', label: 'To-do ID', required: true }], outputs: { todo_id: 'string', completed: 'boolean' } },
      { key: 'list_messages', name: 'List Messages', description: 'List messages in a project message board', inputs: [{ name: 'project_id', type: 'string', label: 'Project ID', required: true }], outputs: { messages: 'array' } },
      { key: 'create_message', name: 'Create Message', description: 'Post a message to a project. Writes data — put a Human Approval step before this.', inputs: [{ name: 'project_id', type: 'string', label: 'Project ID', required: true }, { name: 'subject', type: 'string', label: 'Subject', required: true }, { name: 'content', type: 'string', label: 'Content (HTML)', required: true }], outputs: { message: 'object' } },
    ],
    triggers: [
      { key: 'new_todo', name: 'New Todo', description: 'Triggered when a new todo is created on the watched Basecamp todolist', outputs: { id: 'string', content: 'string', dueOn: 'string', completed: 'boolean', createdAt: 'string', bucketId: 'string', todolistId: 'string' } },
    ],
    inputFields: [{ name: 'accountId', type: 'string', label: 'Basecamp account ID', required: true, description: 'Your Basecamp account number (numeric)' }],
  },
  {
    key: 'brevo',
    name: 'Brevo',
    description: 'Sync contacts, send transactional email and SMS via Brevo',
    category: 'marketing',
    logoUrl: '/integrations/brevo.svg',
    isPremium: false,
    authTypes: ['api_key'],
    operations: [
      { key: 'list_contacts', name: 'List Contacts', description: 'List Brevo contacts', inputs: [{ name: 'limit', type: 'number', label: 'Limit (max 100)' }], outputs: { contacts: 'array' } },
      { key: 'create_contact', name: 'Create Contact', description: 'Create a contact. Writes data — put a Human Approval step before this.', inputs: [{ name: 'email', type: 'string', label: 'Email', required: true }, { name: 'attributes', type: 'object', label: 'Attributes (JSON)' }, { name: 'list_ids', type: 'array', label: 'List IDs' }], outputs: { id: 'number', contact: 'object' } },
      { key: 'list_lists', name: 'List Lists', description: 'List Brevo contact lists', inputs: [{ name: 'limit', type: 'number', label: 'Limit (max 50)' }], outputs: { lists: 'array' } },
      { key: 'send_email', name: 'Send Email', description: 'Send a transactional email. Writes data — put a Human Approval step before this.', inputs: [{ name: 'to', type: 'object', label: 'To ({email, name} or array)', required: true }, { name: 'sender', type: 'object', label: 'Sender ({email, name})', required: true }, { name: 'subject', type: 'string', label: 'Subject', required: true }, { name: 'html_content', type: 'string', label: 'HTML content' }, { name: 'text', type: 'string', label: 'Plain text fallback' }], outputs: { id: 'string', message: 'object' } },
      { key: 'send_sms', name: 'Send SMS', description: 'Send a transactional SMS. Writes data — put a Human Approval step before this.', inputs: [{ name: 'recipient', type: 'string', label: 'Recipient (E.164)', required: true }, { name: 'sender', type: 'string', label: 'Sender name', required: true }, { name: 'content', type: 'string', label: 'Content', required: true }], outputs: { message: 'object' } },
      { key: 'add_contact_to_list', name: 'Add Contact to List', description: 'Add contacts to a list. Writes data — put a Human Approval step before this.', inputs: [{ name: 'list_id', type: 'number', label: 'List ID', required: true }, { name: 'emails', type: 'array', label: 'Emails array', required: true }], outputs: { list_id: 'number', added: 'number' } },
    ],
    triggers: [
      { key: 'new_contact', name: 'New Contact', description: 'Checks for new contacts every few minutes and starts the workflow once per contact', outputs: { id: 'string', email: 'string', firstName: 'string', lastName: 'string', listIds: 'array', createdAt: 'string' } },
    ],
    inputFields: [],
  },
  {
    key: 'constant_contact',
    name: 'Constant Contact',
    description: 'List and create Constant Contact contacts, lists, and campaigns',
    category: 'marketing',
    logoUrl: '/integrations/constant-contact.svg',
    isPremium: false,
    authTypes: ['oauth2'],
    operations: [
      { key: 'list_contacts', name: 'List Contacts', description: 'List Constant Contact contacts', inputs: [{ name: 'limit', type: 'number', label: 'Limit (max 500)' }], outputs: { contacts: 'array' } },
      { key: 'create_contact', name: 'Create Contact', description: 'Create a Constant Contact contact. Writes data — put a Human Approval step before this.', inputs: [{ name: 'email', type: 'string', label: 'Email', required: true }, { name: 'first_name', type: 'string', label: 'First name' }, { name: 'last_name', type: 'string', label: 'Last name' }, { name: 'phone', type: 'string', label: 'Phone' }, { name: 'list_ids', type: 'array', label: 'List IDs' }], outputs: { contact: 'object' } },
      { key: 'list_lists', name: 'List Lists', description: 'List Constant Contact contact lists', inputs: [], outputs: { lists: 'array' } },
      { key: 'list_campaigns', name: 'List Email Campaigns', description: 'List sent Constant Contact email campaigns', inputs: [], outputs: { campaigns: 'array' } },
      { key: 'update_contact', name: 'Update Contact', description: 'Update a Constant Contact contact. Writes data — put a Human Approval step before this.', inputs: [{ name: 'contact_id', type: 'string', label: 'Contact ID', required: true }, { name: 'first_name', type: 'string', label: 'First name' }, { name: 'last_name', type: 'string', label: 'Last name' }, { name: 'phone', type: 'string', label: 'Phone' }, { name: 'email', type: 'string', label: 'Email' }], outputs: { contact: 'object' } },
      { key: 'send_campaign', name: 'Send Campaign', description: 'Schedule a campaign for immediate send. Writes data — put a Human Approval step before this.', inputs: [{ name: 'campaign_id', type: 'string', label: 'Campaign ID', required: true }], outputs: { schedule: 'object' } },
    ],
    triggers: [],
    inputFields: [],
  },
  {
    key: 'greenhouse',
    name: 'Greenhouse',
    description: 'List Greenhouse candidates, applications, and jobs',
    category: 'productivity',
    logoUrl: '/integrations/greenhouse.svg',
    isPremium: false,
    authTypes: ['api_key', 'oauth2'],
    operations: [
      { key: 'list_candidates', name: 'List Candidates', description: 'List Greenhouse candidates', inputs: [{ name: 'per_page', type: 'number', label: 'Per page (max 500)' }], outputs: { candidates: 'array' } },
      { key: 'get_candidate', name: 'Get Candidate', description: 'Get a Greenhouse candidate by ID', inputs: [{ name: 'candidate_id', type: 'string', label: 'Candidate ID', required: true }], outputs: { candidate: 'object' } },
      { key: 'list_applications', name: 'List Applications', description: 'List applications for a candidate', inputs: [{ name: 'candidate_id', type: 'string', label: 'Candidate ID', required: true }], outputs: { applications: 'array' } },
      { key: 'list_jobs', name: 'List Jobs', description: 'List Greenhouse jobs', inputs: [{ name: 'per_page', type: 'number', label: 'Per page (max 500)' }], outputs: { jobs: 'array' } },
      { key: 'add_candidate', name: 'Add Candidate', description: 'Add a new candidate. Writes data — put a Human Approval step before this.', inputs: [{ name: 'first_name', type: 'string', label: 'First name' }, { name: 'last_name', type: 'string', label: 'Last name' }, { name: 'email', type: 'string', label: 'Email' }, { name: 'phone', type: 'string', label: 'Phone' }, { name: 'resume_url', type: 'string', label: 'Resume URL' }], outputs: { candidate: 'object' } },
      { key: 'advance_application', name: 'Advance Application', description: 'Move an application to a new stage. Writes data — put a Human Approval step before this.', inputs: [{ name: 'application_id', type: 'string', label: 'Application ID', required: true }, { name: 'stage_id', type: 'string', label: 'Stage ID', required: true }], outputs: { application: 'object' } },
    ],
    triggers: [
      { key: 'new_candidate', name: 'New Candidate', description: 'Triggered when a new candidate is created in Greenhouse', outputs: { id: 'number', firstName: 'string', lastName: 'string', createdAt: 'string' } },
    ],
    inputFields: [],
  },
  {
    key: 'lever',
    name: 'Lever',
    description: 'List and create Lever candidates, applications, and postings',
    category: 'productivity',
    logoUrl: '/integrations/lever.svg',
    isPremium: false,
    authTypes: ['oauth2'],
    operations: [
      { key: 'list_candidates', name: 'List Candidates', description: 'List Lever candidates', inputs: [{ name: 'limit', type: 'number', label: 'Limit (max 100)' }], outputs: { candidates: 'array' } },
      { key: 'get_candidate', name: 'Get Candidate', description: 'Get a Lever candidate by ID', inputs: [{ name: 'candidate_id', type: 'string', label: 'Candidate ID', required: true }], outputs: { candidate: 'object' } },
      { key: 'list_postings', name: 'List Postings', description: 'List Lever job postings', inputs: [{ name: 'limit', type: 'number', label: 'Limit (max 100)' }], outputs: { postings: 'array' } },
      { key: 'create_candidate', name: 'Create Candidate', description: 'Create a Lever candidate. Writes data — put a Human Approval step before this.', inputs: [{ name: 'name', type: 'string', label: 'Name' }, { name: 'emails', type: 'array', label: 'Emails array' }, { name: 'phones', type: 'array', label: 'Phones array' }, { name: 'tags', type: 'array', label: 'Tags array' }], outputs: { candidate: 'object' } },
      { key: 'list_applications', name: 'List Applications', description: 'List applications for a candidate', inputs: [{ name: 'candidate_id', type: 'string', label: 'Candidate ID', required: true }], outputs: { applications: 'array' } },
      { key: 'add_candidate_note', name: 'Add Note to Candidate', description: 'Add a note to a candidate. Writes data — put a Human Approval step before this.', inputs: [{ name: 'candidate_id', type: 'string', label: 'Candidate ID', required: true }, { name: 'note', type: 'string', label: 'Note text', required: true }], outputs: { note: 'object' } },
    ],
    triggers: [
      { key: 'new_candidate', name: 'New Candidate', description: 'Triggered when a new candidate is created in Lever', outputs: { id: 'string', name: 'string', tags: 'array', createdAt: 'number' } },
    ],
    inputFields: [],
  },
  {
    key: 'bamboohr',
    name: 'BambooHR',
    description: 'List BambooHR employees, manage time-off, and pull reports',
    category: 'productivity',
    logoUrl: '/integrations/bamboohr.svg',
    isPremium: false,
    authTypes: ['api_key'],
    operations: [
      { key: 'list_employees', name: 'List Employees', description: 'List BambooHR employees in a directory', inputs: [], outputs: { employees: 'array' } },
      { key: 'get_employee', name: 'Get Employee', description: 'Get a BambooHR employee by ID', inputs: [{ name: 'employee_id', type: 'string', label: 'Employee ID', required: true }, { name: 'fields', type: 'string', label: 'Fields (comma-separated)' }], outputs: { employee: 'object' } },
      { key: 'update_employee', name: 'Update Employee', description: 'Update BambooHR employee fields. Writes data — put a Human Approval step before this.', inputs: [{ name: 'employee_id', type: 'string', label: 'Employee ID', required: true }, { name: 'fields', type: 'object', label: 'Fields to update (JSON)', required: true }], outputs: { employee_id: 'string', updated: 'boolean' } },
      { key: 'list_time_off_requests', name: 'List Time-Off Requests', description: 'List BambooHR time-off requests', inputs: [{ name: 'limit', type: 'number', label: 'Limit (max 100)' }], outputs: { requests: 'array' } },
      { key: 'list_departments', name: 'List Departments', description: 'List BambooHR company departments', inputs: [], outputs: { lists: 'object' } },
      { key: 'list_reports', name: 'List Reports', description: 'List BambooHR custom reports', inputs: [], outputs: { reports: 'array' } },
    ],
    triggers: [
      { key: 'new_employee', name: 'New Employee', description: 'Triggered when a new employee is added in BambooHR', outputs: { id: 'string', displayName: 'string', jobTitle: 'string', department: 'string', location: 'string', workEmail: 'string', workPhone: 'string' } },
    ],
    inputFields: [{ name: 'site', type: 'string', label: 'BambooHR subdomain', required: true }],
  },
  {
    key: 'gusto',
    name: 'Gusto',
    description: 'List Gusto employees, contractors, and payrolls; create and update employees',
    category: 'productivity',
    logoUrl: '/integrations/gusto.svg',
    isPremium: false,
    authTypes: ['oauth2'],
    operations: [
      { key: 'list_employees', name: 'List Employees', description: 'List Gusto employees for a company', inputs: [{ name: 'company_id', type: 'string', label: 'Company ID', required: true }], outputs: { employees: 'array' } },
      { key: 'get_employee', name: 'Get Employee', description: 'Get a Gusto employee by ID', inputs: [{ name: 'employee_id', type: 'string', label: 'Employee ID', required: true }], outputs: { employee: 'object' } },
      { key: 'list_companies', name: 'List Companies', description: 'Identify the current user and their companies', inputs: [], outputs: { me: 'object' } },
      { key: 'create_employee', name: 'Create Employee', description: 'Create a Gusto employee. Writes data — put a Human Approval step before this.', inputs: [{ name: 'company_id', type: 'string', label: 'Company ID', required: true }, { name: 'first_name', type: 'string', label: 'First name', required: true }, { name: 'last_name', type: 'string', label: 'Last name', required: true }, { name: 'email', type: 'string', label: 'Email' }, { name: 'phone', type: 'string', label: 'Phone' }, { name: 'job_title', type: 'string', label: 'Job title' }], outputs: { employee: 'object' } },
      { key: 'update_employee', name: 'Update Employee', description: 'Update a Gusto employee. Writes data — put a Human Approval step before this.', inputs: [{ name: 'employee_id', type: 'string', label: 'Employee ID', required: true }, { name: 'first_name', type: 'string', label: 'First name' }, { name: 'last_name', type: 'string', label: 'Last name' }, { name: 'email', type: 'string', label: 'Email' }, { name: 'phone', type: 'string', label: 'Phone' }, { name: 'job_title', type: 'string', label: 'Job title' }], outputs: { employee: 'object' } },
      { key: 'list_payrolls', name: 'List Payrolls', description: 'List Gusto payrolls for a company', inputs: [{ name: 'company_id', type: 'string', label: 'Company ID', required: true }], outputs: { payrolls: 'array' } },
      { key: 'list_contractors', name: 'List Contractors', description: 'List Gusto contractors for a company', inputs: [{ name: 'company_id', type: 'string', label: 'Company ID', required: true }], outputs: { contractors: 'array' } },
    ],
    triggers: [],
    inputFields: [],
  },
  {
    key: 'mixpanel',
    name: 'Mixpanel',
    description: 'Track events and list Mixpanel events, people, and funnels',
    category: 'analytics',
    logoUrl: '/integrations/mixpanel.svg',
    isPremium: false,
    authTypes: ['basic_auth'],
    operations: [
      { key: 'list_events', name: 'List Events', description: 'List Mixpanel events in the project', inputs: [{ name: 'from_date', type: 'string', label: 'From date (YYYY-MM-DD)', required: true }, { name: 'to_date', type: 'string', label: 'To date (YYYY-MM-DD)', required: true }, { name: 'event', type: 'array', label: 'Event names' }], outputs: { events: 'object' } },
      { key: 'list_event_properties', name: 'List Event Properties', description: 'List the top values for a property on an event', inputs: [{ name: 'event_name', type: 'string', label: 'Event name', required: true }, { name: 'property_name', type: 'string', label: 'Property name', required: true }], outputs: { properties: 'object' } },
      { key: 'get_funnel', name: 'Get Funnel', description: 'Get a Mixpanel funnel report', inputs: [{ name: 'funnel_id', type: 'string', label: 'Funnel ID', required: true }, { name: 'from_date', type: 'string', label: 'From date (YYYY-MM-DD)', required: true }, { name: 'to_date', type: 'string', label: 'To date (YYYY-MM-DD)', required: true }], outputs: { funnel: 'object' } },
      { key: 'list_people', name: 'List People', description: 'List Mixpanel people profiles', inputs: [{ name: 'limit', type: 'number', label: 'Limit (max 10000)' }], outputs: { people: 'array' } },
      { key: 'track_event', name: 'Track Event', description: 'Send an event to Mixpanel. Writes data — put a Human Approval step before this.', inputs: [{ name: 'event', type: 'string', label: 'Event name', required: true }, { name: 'distinct_id', type: 'string', label: 'Distinct ID', required: true }, { name: 'properties', type: 'object', label: 'Event properties (JSON)' }], outputs: { result: 'boolean' } },
      { key: 'set_user_profile', name: 'Set User Profile', description: 'Update a Mixpanel user profile. Writes data — put a Human Approval step before this.', inputs: [{ name: 'distinct_id', type: 'string', label: 'Distinct ID', required: true }, { name: 'properties', type: 'object', label: 'Profile properties (JSON)', required: true }], outputs: { ok: 'boolean' } },
    ],
    triggers: [
      { key: 'new_event', name: 'New Event', description: 'Triggered on new tracked Mixpanel events', outputs: { eventName: 'string', distinctId: 'string', time: 'number', properties: 'object' } },
    ],
    inputFields: [{ name: 'project_token', type: 'string', label: 'Project token (for write operations)' }],
  },
  {
    key: 'box',
    name: 'Box',
    description: 'List, upload, share, and download Box files',
    category: 'storage',
    logoUrl: '/integrations/box.svg',
    isPremium: false,
    authTypes: ['oauth2'],
    operations: [
      { key: 'list_files', name: 'List Files', description: 'List files in a Box folder', inputs: [{ name: 'folder_id', type: 'string', label: 'Folder ID (0 = root)' }, { name: 'limit', type: 'number', label: 'Limit (max 1000)' }], outputs: { files: 'array' } },
      { key: 'get_file', name: 'Get File Metadata', description: 'Get Box file metadata by ID', inputs: [{ name: 'file_id', type: 'string', label: 'File ID', required: true }], outputs: { file: 'object' } },
      { key: 'download_file', name: 'Download File', description: 'Download the binary content of a Box file', inputs: [{ name: 'file_id', type: 'string', label: 'File ID', required: true }], outputs: { content: 'string', contentType: 'string', size: 'number' } },
      { key: 'create_folder', name: 'Create Folder', description: 'Create a Box folder. Writes data — put a Human Approval step before this.', inputs: [{ name: 'name', type: 'string', label: 'Folder name', required: true }, { name: 'parent_folder_id', type: 'string', label: 'Parent folder ID (default root)' }], outputs: { id: 'string', folder: 'object' } },
      { key: 'upload_file', name: 'Upload File', description: 'Upload a small text file. Writes data — put a Human Approval step before this.', inputs: [{ name: 'filename', type: 'string', label: 'Filename', required: true }, { name: 'content', type: 'string', label: 'File content', required: true }, { name: 'parent_folder_id', type: 'string', label: 'Parent folder ID (default root)' }], outputs: { file: 'object' } },
      { key: 'share_file', name: 'Share File', description: 'Create a shared link. Writes data — put a Human Approval step before this.', inputs: [{ name: 'file_id', type: 'string', label: 'File ID', required: true }], outputs: { shared_link: 'object', file: 'object' } },
    ],
    triggers: [
      { key: 'new_file', name: 'New File', description: 'Triggered when a new file appears in the watched Box folder', outputs: { id: 'string', name: 'string', size: 'number', modifiedAt: 'string', etag: 'string', type: 'string' } },
    ],
    inputFields: [],
  },
  {
    key: 'monday',
    name: 'Monday.com',
    description: 'List Monday.com boards, items, teams; create and update items',
    category: 'productivity',
    logoUrl: '/integrations/monday.svg',
    isPremium: false,
    authTypes: ['oauth2', 'api_key'],
    operations: [
      { key: 'list_boards', name: 'List Boards', description: 'List Monday.com boards', inputs: [{ name: 'limit', type: 'number', label: 'Limit (max 1000)' }], outputs: { result: 'object' } },
      { key: 'list_items', name: 'List Items', description: 'List items on a board', inputs: [{ name: 'board_id', type: 'string', label: 'Board ID', required: true }, { name: 'limit', type: 'number', label: 'Limit (max 1000)' }], outputs: { result: 'object' } },
      { key: 'create_item', name: 'Create Item', description: 'Create an item on a board. Writes data — put a Human Approval step before this.', inputs: [{ name: 'board_id', type: 'string', label: 'Board ID', required: true }, { name: 'item_name', type: 'string', label: 'Item name', required: true }, { name: 'group_id', type: 'string', label: 'Group ID (optional)' }], outputs: { result: 'object' } },
      { key: 'update_item', name: 'Update Item', description: 'Update column values on an item. Writes data — put a Human Approval step before this.', inputs: [{ name: 'board_id', type: 'string', label: 'Board ID', required: true }, { name: 'item_id', type: 'string', label: 'Item ID', required: true }, { name: 'column_values', type: 'string', label: 'Column values (JSON string)', required: true }], outputs: { result: 'object' } },
      { key: 'list_teams', name: 'List Teams', description: 'List Monday.com teams', inputs: [], outputs: { result: 'object' } },
      { key: 'list_users', name: 'List Users', description: 'List Monday.com users', inputs: [], outputs: { result: 'object' } },
      { key: 'archive_item', name: 'Archive Item', description: 'Archive an item. Writes data — put a Human Approval step before this.', inputs: [{ name: 'item_id', type: 'string', label: 'Item ID', required: true }], outputs: { result: 'object' } },
      { key: 'create_subitem', name: 'Create Subitem', description: 'Create a subitem. Writes data — put a Human Approval step before this.', inputs: [{ name: 'parent_item_id', type: 'string', label: 'Parent item ID', required: true }, { name: 'subitem_name', type: 'string', label: 'Subitem name', required: true }], outputs: { result: 'object' } },
    ],
    triggers: [
      { key: 'new_item', name: 'New Item', description: 'Triggered when a new item is created on the watched board', outputs: { id: 'string', name: 'string', boardId: 'string', groupId: 'string', groupTitle: 'string', createdAt: 'string' } },
    ],
    inputFields: [],
  },
  {
    key: 'docusign',
    name: 'DocuSign',
    description: 'Send envelopes for signature, list envelopes, void envelopes',
    category: 'productivity',
    logoUrl: '/integrations/docusign.svg',
    isPremium: false,
    authTypes: ['oauth2'],
    operations: [
      { key: 'list_envelopes', name: 'List Envelopes', description: 'List envelopes in the account', inputs: [{ name: 'count', type: 'number', label: 'Count (max 100)' }, { name: 'from_date', type: 'string', label: 'From date (YYYY-MM-DD, default 30 days ago)' }], outputs: { envelopes: 'array' } },
      { key: 'get_envelope', name: 'Get Envelope', description: 'Get an envelope by ID', inputs: [{ name: 'envelope_id', type: 'string', label: 'Envelope ID', required: true }], outputs: { envelope: 'object' } },
      { key: 'list_recipients', name: 'List Recipients', description: 'List recipients of an envelope', inputs: [{ name: 'envelope_id', type: 'string', label: 'Envelope ID', required: true }], outputs: { recipients: 'array', carbonCopies: 'array' } },
      { key: 'send_envelope', name: 'Send Envelope', description: 'Send an envelope for signature. Writes data — put a Human Approval step before this.', inputs: [{ name: 'email_subject', type: 'string', label: 'Email subject' }, { name: 'signers', type: 'array', label: 'Signers array (each: {email, name, recipientId})', required: true }, { name: 'documents', type: 'array', label: 'Documents array (each: {documentId, name, fileExtension})', required: true }], outputs: { envelopeId: 'string', envelope: 'object' } },
      { key: 'create_envelope_draft', name: 'Create Draft Envelope', description: 'Create a draft envelope. Writes data — put a Human Approval step before this.', inputs: [{ name: 'email_subject', type: 'string', label: 'Email subject' }, { name: 'signers', type: 'array', label: 'Signers array', required: true }, { name: 'documents', type: 'array', label: 'Documents array', required: true }], outputs: { envelopeId: 'string', envelope: 'object' } },
      { key: 'void_envelope', name: 'Void Envelope', description: 'Void an in-progress envelope. Writes data — put a Human Approval step before this.', inputs: [{ name: 'envelope_id', type: 'string', label: 'Envelope ID', required: true }, { name: 'voided_reason', type: 'string', label: 'Voided reason' }], outputs: { envelopeId: 'string', voided: 'boolean' } },
    ],
    triggers: [
      { key: 'new_envelope', name: 'New Envelope', description: 'Triggered when a new envelope is created in DocuSign', outputs: { envelopeId: 'string', status: 'string', subject: 'string', senderUserName: 'string', senderEmail: 'string', sentDate: 'string', createdDate: 'string' } },
    ],
    inputFields: [{ name: 'accountId', type: 'string', label: 'DocuSign Account ID', description: 'From DocuSign admin — bypasses the login_information discovery call' }],
  },
  {
    key: 'mailgun',
    name: 'Mailgun',
    description: 'Send transactional email and manage mailing lists',
    category: 'marketing',
    logoUrl: '/integrations/mailgun.svg',
    isPremium: false,
    authTypes: ['api_key'],
    operations: [
      { key: 'send_email', name: 'Send Email', description: 'Send a transactional email. Writes data — put a Human Approval step before this.', inputs: [{ name: 'from', type: 'string', label: 'From', required: true }, { name: 'to', type: 'string', label: 'To', required: true }, { name: 'subject', type: 'string', label: 'Subject', required: true }, { name: 'text', type: 'string', label: 'Plain text body' }, { name: 'html', type: 'string', label: 'HTML body' }, { name: 'cc', type: 'string', label: 'Cc' }, { name: 'bcc', type: 'string', label: 'Bcc' }, { name: 'tag', type: 'string', label: 'Tag' }, { name: 'campaign_id', type: 'string', label: 'Campaign ID' }], outputs: { id: 'string', message: 'object' } },
      { key: 'list_events', name: 'List Events', description: 'List Mailgun events (delivered, opened, clicked)', inputs: [{ name: 'limit', type: 'number', label: 'Limit (max 300)' }, { name: 'event', type: 'string', label: 'Event type filter' }, { name: 'begin', type: 'string', label: 'Begin time' }, { name: 'end', type: 'string', label: 'End time' }], outputs: { events: 'array' } },
      { key: 'list_routes', name: 'List Routes', description: 'List Mailgun inbound routes', inputs: [], outputs: { routes: 'array' } },
      { key: 'list_mailing_lists', name: 'List Mailing Lists', description: 'List Mailgun mailing lists', inputs: [], outputs: { lists: 'array' } },
      { key: 'add_list_member', name: 'Add Mailing List Member', description: 'Subscribe an address to a mailing list. Writes data — put a Human Approval step before this.', inputs: [{ name: 'list_address', type: 'string', label: 'List address (mailing list email)', required: true }, { name: 'address', type: 'string', label: 'Subscriber email', required: true }, { name: 'name', type: 'string', label: 'Name' }, { name: 'vars', type: 'object', label: 'Subscriber vars (JSON)' }], outputs: { member: 'object' } },
    ],
    triggers: [
      { key: 'new_event', name: 'New Event', description: 'Triggered on new Mailgun delivery events for the watched domain', outputs: { id: 'string', event: 'string', recipient: 'string', subject: 'string', messageId: 'string', timestamp: 'number' } },
    ],
    inputFields: [{ name: 'domain', type: 'string', label: 'Sending domain', required: true, description: 'The Mailgun domain you verified (e.g. mg.example.com)' }, { name: 'region', type: 'select', label: 'Region', options: ['US', 'EU'] }],
  },
  {
    key: 'postmark',
    name: 'Postmark',
    description: 'Send transactional email via Postmark SMTP',
    category: 'marketing',
    logoUrl: '/integrations/postmark.svg',
    isPremium: false,
    authTypes: ['api_key'],
    operations: [
      { key: 'send_email', name: 'Send Email', description: 'Send a transactional email. Writes data — put a Human Approval step before this.', inputs: [{ name: 'from', type: 'string', label: 'From', required: true }, { name: 'to', type: 'string', label: 'To', required: true }, { name: 'subject', type: 'string', label: 'Subject', required: true }, { name: 'html_body', type: 'string', label: 'HTML body' }, { name: 'text_body', type: 'string', label: 'Plain text body' }, { name: 'cc', type: 'string', label: 'Cc' }, { name: 'bcc', type: 'string', label: 'Bcc' }, { name: 'reply_to', type: 'string', label: 'Reply-to' }, { name: 'tag', type: 'string', label: 'Tag' }, { name: 'message_stream', type: 'string', label: 'Message stream' }], outputs: { messageId: 'string', message: 'object' } },
      { key: 'send_email_with_template', name: 'Send Email with Template', description: 'Send a transactional email using a Postmark template. Writes data — put a Human Approval step before this.', inputs: [{ name: 'from', type: 'string', label: 'From', required: true }, { name: 'to', type: 'string', label: 'To', required: true }, { name: 'template_id', type: 'string', label: 'Template ID (numeric) or alias (string)', required: true }, { name: 'template_model', type: 'object', label: 'Template model (JSON)' }, { name: 'message_stream', type: 'string', label: 'Message stream' }], outputs: { messageId: 'string', message: 'object' } },
      { key: 'list_templates', name: 'List Templates', description: 'List Postmark templates', inputs: [{ name: 'count', type: 'number', label: 'Count (max 500)' }], outputs: { templates: 'array' } },
      { key: 'list_bounces', name: 'List Bounces', description: 'List Postmark bounces', inputs: [{ name: 'count', type: 'number', label: 'Count (max 500)' }], outputs: { bounces: 'array' } },
      { key: 'list_servers', name: 'List Servers', description: 'List Postmark servers', inputs: [{ name: 'count', type: 'number', label: 'Count (max 500)' }], outputs: { servers: 'array' } },
    ],
    triggers: [
      { key: 'new_bounce', name: 'New Bounce', description: 'Triggered when Postmark records an email bounce', outputs: { id: 'number', email: 'string', subject: 'string', type: 'string', typeCode: 'number', bouncedAt: 'string', dumpAvailable: 'boolean', inactive: 'boolean', canActivate: 'boolean' } },
    ],
    inputFields: [],
  },
  {
    key: 'google_analytics_4',
    name: 'Google Analytics 4',
    description: 'Run GA4 reports, list properties, get metadata',
    category: 'analytics',
    logoUrl: '/integrations/google-analytics-4.svg',
    isPremium: false,
    authTypes: ['oauth2'],
    operations: [
      { key: 'run_report', name: 'Run Report', description: 'Run a GA4 report', inputs: [{ name: 'property_id', type: 'string', label: 'GA4 property ID', required: true }, { name: 'dimensions', type: 'array', label: 'Dimensions array (e.g. [{name:"date"}])', required: true }, { name: 'metrics', type: 'array', label: 'Metrics array (e.g. [{name:"sessions"}])', required: true }, { name: 'start_date', type: 'string', label: 'Start date (default 7daysAgo)' }, { name: 'end_date', type: 'string', label: 'End date (default today)' }, { name: 'date_range', type: 'object', label: 'Date range object (overrides start_date/end_date)' }, { name: 'limit', type: 'number', label: 'Limit (max 10000)' }, { name: 'offset', type: 'number', label: 'Offset' }], outputs: { rows: 'array', totals: 'array', rowCount: 'number' } },
      { key: 'list_properties', name: 'List Properties', description: 'List GA4 properties accessible to the credential', inputs: [], outputs: { properties: 'array' } },
      { key: 'get_property', name: 'Get Property', description: 'Get metadata for a GA4 property', inputs: [{ name: 'property_id', type: 'string', label: 'GA4 property ID', required: true }], outputs: { property: 'object' } },
      { key: 'get_metadata', name: 'Get Metadata', description: 'Get available dimensions and metrics for a property', inputs: [{ name: 'property_id', type: 'string', label: 'GA4 property ID', required: true }], outputs: { dimensions: 'array', metrics: 'array' } },
      { key: 'run_realtime_report', name: 'Run Real-Time Report', description: 'Run a real-time report', inputs: [{ name: 'property_id', type: 'string', label: 'GA4 property ID', required: true }, { name: 'dimensions', type: 'array', label: 'Dimensions array', required: true }, { name: 'metrics', type: 'array', label: 'Metrics array', required: true }, { name: 'limit', type: 'number', label: 'Limit (max 10000)' }], outputs: { rows: 'array', totals: 'array' } },
    ],
    triggers: [
      { key: 'new_report_row', name: 'New Report Row', description: 'Triggered when the GA4 report returns new rows', outputs: { rowId: 'string' } },
    ],
    inputFields: [],
  },
  {
    key: 'plaid',
    name: 'Plaid',
    description: 'Connect to bank accounts, list transactions, get balances',
    category: 'accounting',
    logoUrl: '/integrations/plaid.svg',
    isPremium: false,
    authTypes: ['api_key'],
    operations: [
      { key: 'create_link_token', name: 'Create Link Token', description: 'Create a Link token for opening Plaid Link. Writes data — put a Human Approval step before this.', inputs: [{ name: 'user', type: 'object', label: 'User object ({client_user_id})', required: true }, { name: 'products', type: 'array', label: 'Products array (e.g. ["transactions", "auth"])', required: true }, { name: 'country_codes', type: 'array', label: 'Country codes (e.g. ["US"])', required: true }, { name: 'language', type: 'string', label: 'Language (default en)' }, { name: 'client_name', type: 'string', label: 'Client name' }, { name: 'webhook', type: 'string', label: 'Webhook URL' }], outputs: { link_token: 'string', expiration: 'string' } },
      { key: 'exchange_public_token', name: 'Exchange Public Token', description: 'Exchange a public token (from Plaid Link) for an access token. Writes data — put a Human Approval step before this.', inputs: [{ name: 'public_token', type: 'string', label: 'Public token', required: true }], outputs: { access_token: 'string', item_id: 'string' } },
      { key: 'get_accounts', name: 'Get Accounts', description: 'List accounts for an access token', inputs: [{ name: 'access_token', type: 'string', label: 'Access token', required: true }], outputs: { accounts: 'array' } },
      { key: 'get_account_balance', name: 'Get Account Balance', description: 'Get balances for accounts on an access token', inputs: [{ name: 'access_token', type: 'string', label: 'Access token', required: true }], outputs: { accounts: 'array' } },
      { key: 'get_transactions', name: 'Get Transactions', description: 'List transactions for an access token in a date range', inputs: [{ name: 'access_token', type: 'string', label: 'Access token', required: true }, { name: 'start_date', type: 'string', label: 'Start date (YYYY-MM-DD)', required: true }, { name: 'end_date', type: 'string', label: 'End date (YYYY-MM-DD)', required: true }, { name: 'count', type: 'number', label: 'Count (max 100)' }, { name: 'offset', type: 'number', label: 'Offset' }], outputs: { transactions: 'array', total_transactions: 'number' } },
      { key: 'get_identity', name: 'Get Identity', description: 'Get identity (name, email, phone) for an access token', inputs: [{ name: 'access_token', type: 'string', label: 'Access token', required: true }], outputs: { accounts: 'array' } },
      { key: 'create_sandbox_public_token', name: 'Create Sandbox Public Token (test only)', description: 'Create a sandbox public token. Writes data — put a Human Approval step before this.', inputs: [{ name: 'institution_id', type: 'string', label: 'Institution ID', required: true }, { name: 'initial_products', type: 'array', label: 'Initial products array', required: true }, { name: 'options', type: 'object', label: 'Options' }], outputs: { public_token: 'string' } },
      { key: 'invalidate_access_token', name: 'Invalidate Access Token', description: 'Revoke an access token. Writes data — put a Human Approval step before this.', inputs: [{ name: 'access_token', type: 'string', label: 'Access token', required: true }], outputs: { new_access_token: 'string' } },
    ],
    triggers: [
      { key: 'new_transaction', name: 'New Transaction', description: 'Triggered on new Plaid transactions for the linked account', outputs: { id: 'string', accountId: 'string', amount: 'number', date: 'string', name: 'string', merchantName: 'string', currencyCode: 'string', category: 'string', pending: 'boolean' } },
    ],
    inputFields: [{ name: 'clientId', type: 'string', label: 'Plaid Client ID', required: true }, { name: 'clientSecret', type: 'string', label: 'Plaid Secret', required: true }, { name: 'environment', type: 'select', label: 'Environment', options: ['sandbox', 'development', 'production'] }],
  },
  {
    key: 'gitlab',
    name: 'GitLab',
    description: 'List projects, issues, merge requests, pipelines',
    category: 'developer',
    logoUrl: '/integrations/gitlab.svg',
    isPremium: false,
    authTypes: ['bearer_token'],
    operations: [
      { key: 'list_projects', name: 'List Projects', description: 'List GitLab projects', inputs: [{ name: 'per_page', type: 'number', label: 'Per page (max 100)' }, { name: 'membership', type: 'string', label: 'Membership (default true)' }], outputs: { projects: 'array' } },
      { key: 'list_issues', name: 'List Issues', description: 'List GitLab issues for a project', inputs: [{ name: 'project_id', type: 'string', label: 'Project ID (numeric or url-encoded path)', required: true }, { name: 'per_page', type: 'number', label: 'Per page (max 100)' }], outputs: { issues: 'array' } },
      { key: 'create_issue', name: 'Create Issue', description: 'Create a GitLab issue. Writes data — put a Human Approval step before this.', inputs: [{ name: 'project_id', type: 'string', label: 'Project ID', required: true }, { name: 'title', type: 'string', label: 'Title', required: true }, { name: 'description', type: 'string', label: 'Description' }, { name: 'labels', type: 'array', label: 'Labels' }, { name: 'assignee_ids', type: 'array', label: 'Assignee IDs' }, { name: 'milestone_id', type: 'number', label: 'Milestone ID' }], outputs: { issue: 'object' } },
      { key: 'list_merge_requests', name: 'List Merge Requests', description: 'List GitLab merge requests for a project', inputs: [{ name: 'project_id', type: 'string', label: 'Project ID', required: true }, { name: 'per_page', type: 'number', label: 'Per page (max 100)' }, { name: 'state', type: 'string', label: 'State (default opened)' }], outputs: { mergeRequests: 'array' } },
      { key: 'create_merge_request', name: 'Create Merge Request', description: 'Create a GitLab merge request. Writes data — put a Human Approval step before this.', inputs: [{ name: 'project_id', type: 'string', label: 'Project ID', required: true }, { name: 'source_branch', type: 'string', label: 'Source branch', required: true }, { name: 'target_branch', type: 'string', label: 'Target branch', required: true }, { name: 'title', type: 'string', label: 'Title', required: true }, { name: 'description', type: 'string', label: 'Description' }, { name: 'assignee_id', type: 'number', label: 'Assignee ID' }, { name: 'target_project_id', type: 'number', label: 'Target project ID (for fork MRs)' }], outputs: { mergeRequest: 'object' } },
      { key: 'list_pipelines', name: 'List Pipelines', description: 'List GitLab CI pipelines for a project', inputs: [{ name: 'project_id', type: 'string', label: 'Project ID', required: true }, { name: 'per_page', type: 'number', label: 'Per page (max 100)' }], outputs: { pipelines: 'array' } },
      { key: 'list_groups', name: 'List Groups', description: 'List GitLab groups', inputs: [{ name: 'per_page', type: 'number', label: 'Per page (max 100)' }], outputs: { groups: 'array' } },
      { key: 'get_current_user', name: 'Get Current User', description: 'Get the authenticated GitLab user', inputs: [], outputs: { user: 'object' } },
    ],
    triggers: [
      { key: 'new_merge_request', name: 'New Merge Request', description: 'Triggered when a new merge request is opened in the GitLab project', outputs: { id: 'number', iid: 'number', title: 'string', state: 'string', sourceBranch: 'string', targetBranch: 'string', authorId: 'number', authorUsername: 'string', url: 'string', createdAt: 'string' } },
    ],
    inputFields: [{ name: 'site', type: 'string', label: 'Self-hosted URL (optional)', description: 'Only set for self-hosted GitLab (e.g. https://gitlab.example.com). Leave empty for gitlab.com.' }],
  },
  {
    key: 'vercel',
    name: 'Vercel',
    description: 'List Vercel projects and deployments, deploy and cancel',
    category: 'developer',
    logoUrl: '/integrations/vercel.svg',
    isPremium: false,
    authTypes: ['bearer_token'],
    operations: [
      { key: 'list_projects', name: 'List Projects', description: 'List Vercel projects', inputs: [{ name: 'limit', type: 'number', label: 'Limit (max 100)' }, { name: 'teamId', type: 'string', label: 'Team ID' }], outputs: { projects: 'array' } },
      { key: 'get_project', name: 'Get Project', description: 'Get a Vercel project by ID or name', inputs: [{ name: 'project_id', type: 'string', label: 'Project ID or name' }, { name: 'teamId', type: 'string', label: 'Team ID' }], outputs: { project: 'object' } },
      { key: 'list_deployments', name: 'List Deployments', description: 'List Vercel deployments for a project', inputs: [{ name: 'project_id', type: 'string', label: 'Project ID or name', required: true }, { name: 'limit', type: 'number', label: 'Limit (max 100)' }, { name: 'state', type: 'string', label: 'State filter' }, { name: 'target', type: 'string', label: 'Target filter (production/preview)' }, { name: 'teamId', type: 'string', label: 'Team ID' }], outputs: { deployments: 'array' } },
      { key: 'get_deployment', name: 'Get Deployment', description: 'Get a Vercel deployment by ID', inputs: [{ name: 'deployment_id', type: 'string', label: 'Deployment ID', required: true }, { name: 'teamId', type: 'string', label: 'Team ID' }], outputs: { deployment: 'object' } },
      { key: 'create_deployment', name: 'Create Deployment', description: 'Create a Vercel deployment for a project. Writes data — put a Human Approval step before this.', inputs: [{ name: 'project_id', type: 'string', label: 'Project ID or name', required: true }, { name: 'files', type: 'array', label: 'Files array (gitSource or file manifest)', required: true }, { name: 'target', type: 'string', label: 'Target (production/preview)' }, { name: 'gitSource', type: 'object', label: 'Git source (JSON)' }, { name: 'teamId', type: 'string', label: 'Team ID' }], outputs: { deploymentId: 'string', deployment: 'object' } },
      { key: 'cancel_deployment', name: 'Cancel Deployment', description: 'Cancel an in-progress Vercel deployment. Writes data — put a Human Approval step before this.', inputs: [{ name: 'deployment_id', type: 'string', label: 'Deployment ID', required: true }, { name: 'teamId', type: 'string', label: 'Team ID' }], outputs: { deployment: 'object' } },
      { key: 'list_users', name: 'List Team Members', description: 'List Vercel team members', inputs: [{ name: 'teamId', type: 'string', label: 'Team ID', required: true }], outputs: { users: 'array' } },
      { key: 'get_user', name: 'Get Current User', description: 'Get the authenticated Vercel user', inputs: [], outputs: { user: 'object' } },
    ],
    triggers: [
      { key: 'new_deployment', name: 'New Deployment', description: 'Triggered when a new deployment is created in the Vercel project', outputs: { id: 'string', uid: 'string', url: 'string', state: 'string', readyState: 'string', target: 'string', createdAt: 'number', ready: 'number', projectId: 'string' } },
    ],
    inputFields: [],
  },
  {
    key: 'wise',
    name: 'Wise',
    description: 'List Wise profiles, balances, transfers, recipients; get quotes',
    category: 'accounting',
    logoUrl: '/integrations/wise.svg',
    isPremium: false,
    authTypes: ['api_key'],
    operations: [
      { key: 'list_profiles', name: 'List Profiles', description: 'List Wise profiles (personal/business)', inputs: [], outputs: { profiles: 'array' } },
      { key: 'list_balances', name: 'List Balances', description: 'List balances for a profile', inputs: [{ name: 'profile_id', type: 'string', label: 'Profile ID (or set on credential)' }], outputs: { balances: 'array' } },
      { key: 'list_transfers', name: 'List Transfers', description: 'List Wise transfers for a profile', inputs: [{ name: 'profile_id', type: 'string', label: 'Profile ID' }, { name: 'limit', type: 'number', label: 'Limit (max 100)' }], outputs: { transfers: 'array' } },
      { key: 'get_transfer', name: 'Get Transfer', description: 'Get a Wise transfer by ID', inputs: [{ name: 'transfer_id', type: 'string', label: 'Transfer ID', required: true }], outputs: { transfer: 'object' } },
      { key: 'cancel_transfer', name: 'Cancel Transfer', description: 'Cancel a Wise transfer. Writes data — put a Human Approval step before this.', inputs: [{ name: 'transfer_id', type: 'string', label: 'Transfer ID', required: true }], outputs: { transfer: 'object', canceled: 'boolean' } },
      { key: 'list_recipients', name: 'List Recipients', description: 'List Wise recipient accounts', inputs: [{ name: 'profile_id', type: 'string', label: 'Profile ID' }, { name: 'limit', type: 'number', label: 'Limit (max 100)' }], outputs: { recipients: 'array' } },
      { key: 'get_quote', name: 'Get Quote', description: 'Get a Wise exchange-rate quote', inputs: [{ name: 'source_currency', type: 'string', label: 'Source currency (e.g. USD)', required: true }, { name: 'target_currency', type: 'string', label: 'Target currency (e.g. EUR)', required: true }, { name: 'source_amount', type: 'number', label: 'Source amount', required: true }, { name: 'profile_id', type: 'string', label: 'Profile ID' }], outputs: { quote: 'object' } },
    ],
    triggers: [
      { key: 'new_transfer', name: 'New Transfer', description: 'Triggered on new Wise transfers for the profile', outputs: { id: 'number', status: 'string', reference: 'string', recipientId: 'number', recipientName: 'string', sourceValue: 'number', targetValue: 'number', createdAt: 'string' } },
    ],
    inputFields: [{ name: 'profile_id', type: 'string', label: 'Wise Profile ID', description: 'Required for most operations — find it in your Wise account settings' }],
  },
  {
    key: 'amplitude',
    name: 'Amplitude',
    description: 'Track events, run reports, list user activity',
    category: 'analytics',
    logoUrl: '/integrations/amplitude.svg',
    isPremium: false,
    authTypes: ['basic_auth'],
    operations: [
      { key: 'list_events', name: 'List Events (export)', description: 'List events in a date range (HTTP export API)', inputs: [{ name: 'start_date', type: 'string', label: 'Start date (YYYY-MM-DD or RFC3339)', required: true }, { name: 'end_date', type: 'string', label: 'End date (YYYY-MM-DD or RFC3339)', required: true }, { name: 'event_type', type: 'string', label: 'Event type filter' }], outputs: { raw: 'string', contentType: 'string', size: 'number' } },
      { key: 'get_event_segmentation', name: 'Get Event Segmentation', description: 'Run an event segmentation report', inputs: [{ name: 'event_type', type: 'string', label: 'Event type', required: true }, { name: 'start_date', type: 'string', label: 'Start date (YYYYMMDD)', required: true }, { name: 'end_date', type: 'string', label: 'End date (YYYYMMDD)', required: true }], outputs: { report: 'object' } },
      { key: 'track_event', name: 'Track Event', description: 'Track an event via the HTTP API. Writes data — put a Human Approval step before this.', inputs: [{ name: 'user_id', type: 'string', label: 'User ID' }, { name: 'device_id', type: 'string', label: 'Device ID' }, { name: 'event_type', type: 'string', label: 'Event type', required: true }, { name: 'event_properties', type: 'object', label: 'Event properties (JSON)' }, { name: 'user_properties', type: 'object', label: 'User properties (JSON)' }, { name: 'time', type: 'number', label: 'Time (ms)' }, { name: 'session_id', type: 'number', label: 'Session ID' }, { name: 'platform', type: 'string', label: 'Platform' }], outputs: { ok: 'boolean', response: 'object' } },
      { key: 'list_user_activity', name: 'Get User Activity', description: 'Get recent activity for a user', inputs: [{ name: 'user_id', type: 'string', label: 'User ID' }, { name: 'device_id', type: 'string', label: 'Device ID' }, { name: 'limit', type: 'number', label: 'Limit (max 1000)' }], outputs: { events: 'array' } },
      { key: 'list_user_properties', name: 'Get User Properties', description: 'Get the most recent user properties for a user', inputs: [{ name: 'user_id', type: 'string', label: 'User ID' }, { name: 'device_id', type: 'string', label: 'Device ID' }], outputs: { userProperties: 'object' } },
    ],
    triggers: [
      { key: 'new_event', name: 'New Event', description: 'Triggered on new Amplitude events of the configured type', outputs: { eventType: 'string', userId: 'string', deviceId: 'string', timeMs: 'number', properties: 'object' } },
    ],
    inputFields: [{ name: 'secret_key', type: 'string', label: 'Amplitude Secret Key', description: 'Required for export API alongside the API key (used as basic_auth password)' }],
  },
  {
    key: 'miro',
    name: 'Miro',
    description: 'List boards, create boards, add sticky notes and text widgets',
    category: 'productivity',
    logoUrl: '/integrations/miro.svg',
    isPremium: false,
    authTypes: ['oauth2'],
    operations: [
      { key: 'list_boards', name: 'List Boards', description: 'List Miro boards', inputs: [{ name: 'limit', type: 'number', label: 'Limit (max 50)' }], outputs: { boards: 'array' } },
      { key: 'get_board', name: 'Get Board', description: 'Get a Miro board by ID', inputs: [{ name: 'board_id', type: 'string', label: 'Board ID', required: true }], outputs: { board: 'object' } },
      { key: 'create_board', name: 'Create Board', description: 'Create a Miro board. Writes data — put a Human Approval step before this.', inputs: [{ name: 'name', type: 'string', label: 'Name', required: true }, { name: 'description', type: 'string', label: 'Description' }, { name: 'sharing_policy', type: 'object', label: 'Sharing policy (JSON)' }, { name: 'permission_policy', type: 'object', label: 'Permission policy (JSON)' }], outputs: { id: 'string', board: 'object' } },
      { key: 'list_items', name: 'List Items on Board', description: 'List widgets/items on a board', inputs: [{ name: 'board_id', type: 'string', label: 'Board ID', required: true }, { name: 'limit', type: 'number', label: 'Limit (max 100)' }], outputs: { items: 'array' } },
      { key: 'create_sticky_note', name: 'Create Sticky Note', description: 'Add a sticky note to a board. Writes data — put a Human Approval step before this.', inputs: [{ name: 'board_id', type: 'string', label: 'Board ID', required: true }, { name: 'content', type: 'string', label: 'Content', required: true }, { name: 'shape', type: 'select', label: 'Shape', options: ['square', 'rectangle'] }, { name: 'position', type: 'object', label: 'Position ({x, y})' }, { name: 'style', type: 'object', label: 'Style (JSON)' }], outputs: { id: 'string', sticky: 'object' } },
      { key: 'create_text', name: 'Create Text Widget', description: 'Add a text widget to a board. Writes data — put a Human Approval step before this.', inputs: [{ name: 'board_id', type: 'string', label: 'Board ID', required: true }, { name: 'content', type: 'string', label: 'Content', required: true }, { name: 'position', type: 'object', label: 'Position ({x, y})' }, { name: 'style', type: 'object', label: 'Style (JSON)' }], outputs: { id: 'string', text: 'object' } },
      { key: 'list_team_members', name: 'List Team Members', description: 'List Miro team members', inputs: [{ name: 'team_id', type: 'string', label: 'Team ID', required: true }, { name: 'limit', type: 'number', label: 'Limit (max 50)' }], outputs: { members: 'array' } },
    ],
    triggers: [
      { key: 'new_page', name: 'New Board', description: 'Triggered when a new board is created or discovered in Miro', outputs: { id: 'string', name: 'string', description: 'string', viewLink: 'string', sharingPolicy: 'string' } },
    ],
    inputFields: [],
  },
  {
    key: 'segment',
    name: 'Segment',
    description: 'Identify users, track events, and send data to Segment CDP',
    category: 'analytics',
    logoUrl: '/integrations/segment.svg',
    isPremium: false,
    authTypes: ['bearer_token'],
    operations: [
      { key: 'identify_user', name: 'Identify User', description: 'Identify a user in Segment. Writes data — put a Human Approval step before this.', inputs: [{ name: 'user_id', type: 'string', label: 'User ID', required: true }, { name: 'traits', type: 'object', label: 'User traits (JSON)' }], outputs: { ok: 'boolean' } },
      { key: 'track_event', name: 'Track Event', description: 'Track a custom event in Segment. Writes data — put a Human Approval step before this.', inputs: [{ name: 'user_id', type: 'string', label: 'User ID', required: true }, { name: 'event', type: 'string', label: 'Event name', required: true }, { name: 'properties', type: 'object', label: 'Event properties (JSON)' }], outputs: { ok: 'boolean' } },
      { key: 'page_view', name: 'Page View', description: 'Record a page view in Segment. Writes data — put a Human Approval step before this.', inputs: [{ name: 'user_id', type: 'string', label: 'User ID', required: true }, { name: 'name', type: 'string', label: 'Page name' }, { name: 'category', type: 'string', label: 'Page category' }, { name: 'properties', type: 'object', label: 'Page properties (JSON)' }], outputs: { ok: 'boolean' } },
      { key: 'alias_user', name: 'Alias User', description: 'Merge two user identities in Segment. Writes data — put a Human Approval step before this.', inputs: [{ name: 'previous_id', type: 'string', label: 'Previous ID', required: true }, { name: 'user_id', type: 'string', label: 'New User ID', required: true }], outputs: { ok: 'boolean' } },
      { key: 'group_identify', name: 'Group Identify', description: 'Associate a user with a group in Segment. Writes data — put a Human Approval step before this.', inputs: [{ name: 'user_id', type: 'string', label: 'User ID', required: true }, { name: 'group_id', type: 'string', label: 'Group ID', required: true }, { name: 'traits', type: 'object', label: 'Group traits (JSON)' }], outputs: { ok: 'boolean' } },
    ],
    triggers: [
      { key: 'new_destination', name: 'New Destination', description: 'Triggered when a new Segment destination is added', outputs: { id: 'string', name: 'string', enabled: 'boolean', type: 'string' } },
    ],
    inputFields: [],
  },
  {
    key: 'cloudinary',
    name: 'Cloudinary',
    description: 'Upload, manage, and transform images and videos',
    category: 'storage',
    logoUrl: '/integrations/cloudinary.svg',
    isPremium: false,
    authTypes: ['basic_auth'],
    operations: [
      { key: 'list_resources', name: 'List Resources', description: 'List image/video resources in Cloudinary', inputs: [{ name: 'resource_type', type: 'select', label: 'Resource type', options: ['image', 'video', 'raw'] }, { name: 'max_results', type: 'number', label: 'Max results (max 500)' }], outputs: { resources: 'array' } },
      { key: 'get_resource', name: 'Get Resource', description: 'Get a single resource by public ID', inputs: [{ name: 'public_id', type: 'string', label: 'Public ID', required: true }, { name: 'resource_type', type: 'select', label: 'Resource type', options: ['image', 'video', 'raw'] }], outputs: { resource: 'object' } },
      { key: 'upload_resource', name: 'Upload Resource', description: 'Upload an image by URL to Cloudinary. Writes data — put a Human Approval step before this.', inputs: [{ name: 'file_url', type: 'string', label: 'File URL to upload', required: true }, { name: 'public_id', type: 'string', label: 'Public ID (optional)' }, { name: 'resource_type', type: 'select', label: 'Resource type', options: ['image', 'video', 'raw'] }], outputs: { public_id: 'string', url: 'string' } },
      { key: 'delete_resource', name: 'Delete Resource', description: 'Delete a resource by public ID. Writes data — put a Human Approval step before this.', inputs: [{ name: 'public_id', type: 'string', label: 'Public ID', required: true }, { name: 'resource_type', type: 'select', label: 'Resource type', options: ['image', 'video', 'raw'] }], outputs: { ok: 'boolean' } },
      { key: 'rename_resource', name: 'Rename Resource', description: 'Rename a resource. Writes data — put a Human Approval step before this.', inputs: [{ name: 'from_public_id', type: 'string', label: 'Current Public ID', required: true }, { name: 'to_public_id', type: 'string', label: 'New Public ID', required: true }, { name: 'resource_type', type: 'select', label: 'Resource type', options: ['image', 'video', 'raw'] }], outputs: { public_id: 'string' } },
    ],
    triggers: [],
    inputFields: [{ name: 'cloud_name', type: 'string', label: 'Cloud name', required: true, description: 'Your Cloudinary cloud name (from the dashboard)' }],
  },
  {
    key: 'bigcommerce',
    name: 'BigCommerce',
    description: 'List orders, products, and update your BigCommerce store',
    category: 'ecommerce',
    logoUrl: '/integrations/bigcommerce.svg',
    isPremium: false,
    authTypes: ['bearer_token'],
    operations: [
      { key: 'list_orders', name: 'List Orders', description: 'List BigCommerce orders', inputs: [{ name: 'limit', type: 'number', label: 'Limit (max 250)' }], outputs: { orders: 'array' } },
      { key: 'get_order', name: 'Get Order', description: 'Get a BigCommerce order by ID', inputs: [{ name: 'order_id', type: 'string', label: 'Order ID', required: true }], outputs: { order: 'object' } },
      { key: 'list_products', name: 'List Products', description: 'List BigCommerce products', inputs: [{ name: 'limit', type: 'number', label: 'Limit (max 250)' }], outputs: { products: 'array' } },
      { key: 'get_product', name: 'Get Product', description: 'Get a BigCommerce product by ID', inputs: [{ name: 'product_id', type: 'string', label: 'Product ID', required: true }], outputs: { product: 'object' } },
      { key: 'update_order_status', name: 'Update Order Status', description: 'Update a BigCommerce order status. Writes data — put a Human Approval step before this.', inputs: [{ name: 'order_id', type: 'string', label: 'Order ID', required: true }, { name: 'status', type: 'select', label: 'Status', options: ['Pending', 'Awaiting Fulfillment', 'Awaiting Shipment', 'Awaiting Pickup', 'Awaiting Processing', 'Shipped', 'Completed', 'Cancelled', 'Declined', 'Refunded'] }], outputs: { order: 'object' } },
      { key: 'create_product', name: 'Create Product', description: 'Create a BigCommerce product. Writes data — put a Human Approval step before this.', inputs: [{ name: 'name', type: 'string', label: 'Name', required: true }, { name: 'price', type: 'string', label: 'Price (USD, e.g. 19.99)', required: true }, { name: 'type', type: 'select', label: 'Type', options: ['physical', 'digital'] }, { name: 'description', type: 'string', label: 'Description' }, { name: 'weight', type: 'string', label: 'Weight (oz)' }, { name: 'inventory_level', type: 'number', label: 'Inventory level' }], outputs: { product: 'object' } },
    ],
    triggers: [
      { key: 'new_order', name: 'New Order', description: 'Triggered when a new BigCommerce order is created', outputs: { id: 'string', status: 'string', statusId: 'number', total: 'string', currency: 'string', customerId: 'number', customerEmail: 'string', customerName: 'string', paymentStatus: 'string', dateCreated: 'string' } },
    ],
    inputFields: [{ name: 'store_hash', type: 'string', label: 'Store hash', required: true, description: 'Your BigCommerce store hash (e.g. abc123 from api.bigcommerce.com/stores/abc123/)' }, { name: 'clientId', type: 'string', label: 'Client ID (X-Auth-Client header)', required: true }, { name: 'clientSecret', type: 'string', label: 'Access token (X-Auth-Token header)', required: true }],
  },
  {
    key: 'mailerlite',
    name: 'MailerLite',
    description: 'Manage MailerLite subscribers and groups',
    category: 'marketing',
    logoUrl: '/integrations/mailerlite.svg',
    isPremium: false,
    authTypes: ['api_key'],
    operations: [
      { key: 'list_subscribers', name: 'List Subscribers', description: 'List MailerLite subscribers', inputs: [{ name: 'limit', type: 'number', label: 'Limit (max 100)' }], outputs: { subscribers: 'array' } },
      { key: 'create_subscriber', name: 'Create Subscriber', description: 'Add a new subscriber. Writes data — put a Human Approval step before this.', inputs: [{ name: 'email', type: 'string', label: 'Email', required: true }, { name: 'name', type: 'string', label: 'Name' }, { name: 'fields', type: 'object', label: 'Custom fields (JSON)' }], outputs: { subscriber: 'object' } },
      { key: 'list_groups', name: 'List Groups', description: 'List MailerLite groups (audiences)', inputs: [], outputs: { groups: 'array' } },
      { key: 'add_subscriber_to_group', name: 'Add Subscriber to Group', description: 'Subscribe to a group. Writes data — put a Human Approval step before this.', inputs: [{ name: 'group_id', type: 'string', label: 'Group ID', required: true }, { name: 'email', type: 'string', label: 'Email', required: true }, { name: 'name', type: 'string', label: 'Name' }], outputs: { subscriber: 'object' } },
      { key: 'update_subscriber', name: 'Update Subscriber', description: 'Update a subscriber. Writes data — put a Human Approval step before this.', inputs: [{ name: 'subscriber_id', type: 'string', label: 'Subscriber ID', required: true }, { name: 'name', type: 'string', label: 'Name' }, { name: 'fields', type: 'object', label: 'Custom fields (JSON)' }], outputs: { subscriber: 'object' } },
      { key: 'delete_subscriber', name: 'Delete Subscriber', description: 'Delete a subscriber. Writes data — put a Human Approval step before this.', inputs: [{ name: 'subscriber_id', type: 'string', label: 'Subscriber ID', required: true }], outputs: { ok: 'boolean' } },
    ],
    triggers: [
      { key: 'new_subscriber', name: 'New Subscriber', description: 'Triggered when a new subscriber is added to MailerLite', outputs: { id: 'string', emailAddress: 'string', status: 'string', source: 'string', createdAt: 'string' } },
    ],
    inputFields: [],
  },
  {
    key: 'close_crm',
    name: 'Close CRM',
    description: 'Manage leads, contacts, and tasks in Close CRM',
    category: 'crm',
    logoUrl: '/integrations/close-crm.svg',
    isPremium: false,
    authTypes: ['api_key'],
    operations: [
      { key: 'list_leads', name: 'List Leads', description: 'List Close CRM leads', inputs: [{ name: 'limit', type: 'number', label: 'Limit (max 100)' }], outputs: { leads: 'array' } },
      { key: 'get_lead', name: 'Get Lead', description: 'Get a Close CRM lead by ID', inputs: [{ name: 'lead_id', type: 'string', label: 'Lead ID', required: true }], outputs: { lead: 'object' } },
      { key: 'create_lead', name: 'Create Lead', description: 'Create a Close CRM lead. Writes data — put a Human Approval step before this.', inputs: [{ name: 'name', type: 'string', label: 'Company name', required: true }, { name: 'contacts', type: 'array', label: 'Contacts array (each: {email, name, phone})' }, { name: 'custom', type: 'object', label: 'Custom fields (JSON)' }], outputs: { lead: 'object' } },
      { key: 'update_lead', name: 'Update Lead', description: 'Update a Close CRM lead. Writes data — put a Human Approval step before this.', inputs: [{ name: 'lead_id', type: 'string', label: 'Lead ID', required: true }, { name: 'name', type: 'string', label: 'Company name' }, { name: 'custom', type: 'object', label: 'Custom fields (JSON)' }], outputs: { lead: 'object' } },
      { key: 'list_contacts', name: 'List Contacts', description: 'List Close CRM contacts', inputs: [{ name: 'limit', type: 'number', label: 'Limit (max 100)' }], outputs: { contacts: 'array' } },
      { key: 'create_contact', name: 'Create Contact', description: 'Create a Close CRM contact. Writes data — put a Human Approval step before this.', inputs: [{ name: 'lead_id', type: 'string', label: 'Lead ID', required: true }, { name: 'name', type: 'string', label: 'Contact name', required: true }, { name: 'email', type: 'string', label: 'Email' }, { name: 'phone', type: 'string', label: 'Phone' }], outputs: { contact: 'object' } },
      { key: 'list_activities', name: 'List Activities', description: 'List Close CRM activities', inputs: [{ name: 'limit', type: 'number', label: 'Limit (max 100)' }], outputs: { activities: 'array' } },
      { key: 'create_task', name: 'Create Task', description: 'Create a task in Close CRM. Writes data — put a Human Approval step before this.', inputs: [{ name: 'lead_id', type: 'string', label: 'Lead ID', required: true }, { name: 'text', type: 'string', label: 'Task text', required: true }, { name: 'due_date', type: 'string', label: 'Due date (YYYY-MM-DD)' }], outputs: { task: 'object' } },
    ],
    triggers: [
      { key: 'new_lead', name: 'New Lead', description: 'Triggered when a new lead is recorded in Close CRM', outputs: { id: 'string', action: 'string', objectType: 'string', objectId: 'string', leadId: 'string', dateCreated: 'string', dateUpdated: 'string', userId: 'string', data: 'object', previousData: 'object' } },
    ],
    inputFields: [],
  },
  {
    key: 'workable',
    name: 'Workable',
    description: 'List candidates and jobs, create candidates in Workable ATS',
    category: 'productivity',
    logoUrl: '/integrations/workable.svg',
    isPremium: false,
    authTypes: ['bearer_token'],
    operations: [
      { key: 'list_candidates', name: 'List Candidates', description: 'List Workable candidates', inputs: [{ name: 'limit', type: 'number', label: 'Limit (max 50)' }], outputs: { candidates: 'array' } },
      { key: 'get_candidate', name: 'Get Candidate', description: 'Get a Workable candidate by ID', inputs: [{ name: 'candidate_id', type: 'string', label: 'Candidate ID', required: true }], outputs: { candidate: 'object' } },
      { key: 'list_jobs', name: 'List Jobs', description: 'List Workable job postings', inputs: [], outputs: { jobs: 'array' } },
      { key: 'create_candidate', name: 'Create Candidate', description: 'Add a candidate to Workable. Writes data — put a Human Approval step before this.', inputs: [{ name: 'job_shortcode', type: 'string', label: 'Job shortcode (e.g. ENG-1)', required: true }, { name: 'name', type: 'string', label: 'Candidate name', required: true }, { name: 'email', type: 'string', label: 'Email', required: true }, { name: 'phone', type: 'string', label: 'Phone' }, { name: 'resume_url', type: 'string', label: 'Resume URL' }], outputs: { candidate: 'object' } },
      { key: 'list_stages', name: 'List Stages', description: 'List Workable pipeline stages', inputs: [], outputs: { stages: 'array' } },
    ],
    triggers: [],
    inputFields: [{ name: 'site', type: 'string', label: 'Subdomain (e.g. acme)', required: true, description: 'Your Workable subdomain — the part before .workable.com' }],
  },
  {
    key: 'deel',
    name: 'Deel',
    description: 'List contracts, workers, and payments; create payments in Deel',
    category: 'productivity',
    logoUrl: '/integrations/deel.svg',
    isPremium: false,
    authTypes: ['bearer_token'],
    operations: [
      { key: 'list_contracts', name: 'List Contracts', description: 'List Deel contracts', inputs: [{ name: 'limit', type: 'number', label: 'Limit (max 100)' }], outputs: { contracts: 'array' } },
      { key: 'get_contract', name: 'Get Contract', description: 'Get a Deel contract by ID', inputs: [{ name: 'contract_id', type: 'string', label: 'Contract ID', required: true }], outputs: { contract: 'object' } },
      { key: 'list_workers', name: 'List Workers', description: 'List Deel workers', inputs: [{ name: 'limit', type: 'number', label: 'Limit (max 100)' }], outputs: { workers: 'array' } },
      { key: 'get_worker', name: 'Get Worker', description: 'Get a Deel worker by ID', inputs: [{ name: 'worker_id', type: 'string', label: 'Worker ID', required: true }], outputs: { worker: 'object' } },
      { key: 'list_payments', name: 'List Payments', description: 'List Deel payments', inputs: [{ name: 'limit', type: 'number', label: 'Limit (max 100)' }], outputs: { payments: 'array' } },
      { key: 'create_payment', name: 'Create Payment', description: 'Create a Deel payment. Writes data — put a Human Approval step before this.', inputs: [{ name: 'contract_id', type: 'string', label: 'Contract ID', required: true }, { name: 'amount', type: 'string', label: 'Amount', required: true }, { name: 'currency', type: 'string', label: 'Currency (e.g. USD)' }], outputs: { payment: 'object' } },
      { key: 'list_invoices', name: 'List Invoices', description: 'List Deel invoices', inputs: [{ name: 'limit', type: 'number', label: 'Limit (max 100)' }], outputs: { invoices: 'array' } },
    ],
    triggers: [],
    inputFields: [],
  },
  {
    key: 'personio',
    name: 'Personio',
    description: 'List employees, attendances, projects, and departments in Personio HR',
    category: 'productivity',
    logoUrl: '/integrations/personio.svg',
    isPremium: false,
    authTypes: ['api_key'],
    operations: [
      { key: 'list_employees', name: 'List Employees', description: 'List Personio employees', inputs: [{ name: 'limit', type: 'number', label: 'Limit (max 200)' }], outputs: { employees: 'array' } },
      { key: 'get_employee', name: 'Get Employee', description: 'Get a Personio employee by ID', inputs: [{ name: 'employee_id', type: 'string', label: 'Employee ID', required: true }], outputs: { employee: 'object' } },
      { key: 'list_attendances', name: 'List Attendances', description: 'List Personio attendance records', inputs: [{ name: 'limit', type: 'number', label: 'Limit (max 200)' }], outputs: { attendances: 'array' } },
      { key: 'create_attendance', name: 'Create Attendance', description: 'Record attendance in Personio. Writes data — put a Human Approval step before this.', inputs: [{ name: 'employee_id', type: 'string', label: 'Employee ID', required: true }, { name: 'date', type: 'string', label: 'Date (YYYY-MM-DD)', required: true }, { name: 'start_time', type: 'string', label: 'Start time (HH:MM)' }, { name: 'end_time', type: 'string', label: 'End time (HH:MM)' }], outputs: { attendance: 'object' } },
      { key: 'list_projects', name: 'List Projects', description: 'List Personio projects', inputs: [], outputs: { projects: 'array' } },
      { key: 'list_departments', name: 'List Departments', description: 'List Personio departments', inputs: [], outputs: { departments: 'array' } },
    ],
    triggers: [],
    inputFields: [{ name: 'clientId', type: 'string', label: 'Client ID', required: true }, { name: 'clientSecret', type: 'string', label: 'Client Secret', required: true }],
  },
  {
    key: 'stripe_billing',
    name: 'Stripe Billing',
    description: 'Manage subscriptions, plans, and invoices in Stripe',
    category: 'ecommerce',
    logoUrl: '/integrations/stripe.svg',
    isPremium: false,
    authTypes: ['bearer_token'],
    operations: [
      { key: 'list_subscriptions', name: 'List Subscriptions', description: 'List Stripe subscriptions', inputs: [{ name: 'limit', type: 'number', label: 'Limit (max 100)' }], outputs: { subscriptions: 'array' } },
      { key: 'get_subscription', name: 'Get Subscription', description: 'Get a Stripe subscription by ID', inputs: [{ name: 'subscription_id', type: 'string', label: 'Subscription ID', required: true }], outputs: { subscription: 'object' } },
      { key: 'create_subscription', name: 'Create Subscription', description: 'Create a Stripe subscription. Writes data — put a Human Approval step before this.', inputs: [{ name: 'customer_id', type: 'string', label: 'Customer ID (cus_xxx)', required: true }, { name: 'price_id', type: 'string', label: 'Price ID (price_xxx)', required: true }, { name: 'quantity', type: 'number', label: 'Quantity' }], outputs: { subscription: 'object' } },
      { key: 'cancel_subscription', name: 'Cancel Subscription', description: 'Cancel a Stripe subscription. Writes data — put a Human Approval step before this.', inputs: [{ name: 'subscription_id', type: 'string', label: 'Subscription ID', required: true }], outputs: { subscription: 'object' } },
      { key: 'update_subscription', name: 'Update Subscription', description: 'Update a Stripe subscription. Writes data — put a Human Approval step before this.', inputs: [{ name: 'subscription_id', type: 'string', label: 'Subscription ID', required: true }, { name: 'price_id', type: 'string', label: 'New Price ID' }, { name: 'quantity', type: 'number', label: 'New quantity' }], outputs: { subscription: 'object' } },
      { key: 'list_invoices', name: 'List Invoices', description: 'List Stripe invoices', inputs: [{ name: 'limit', type: 'number', label: 'Limit (max 100)' }], outputs: { invoices: 'array' } },
      { key: 'list_plans', name: 'List Plans', description: 'List Stripe plans (legacy pricing)', inputs: [{ name: 'limit', type: 'number', label: 'Limit (max 100)' }], outputs: { plans: 'array' } },
      { key: 'create_plan', name: 'Create Plan', description: 'Create a Stripe plan (legacy). Writes data — put a Human Approval step before this.', inputs: [{ name: 'amount', type: 'number', label: 'Amount (in cents)', required: true }, { name: 'currency', type: 'string', label: 'Currency (e.g. usd)', required: true }, { name: 'interval', type: 'select', label: 'Interval', options: ['month', 'year', 'week', 'day'] }, { name: 'nickname', type: 'string', label: 'Nickname' }], outputs: { plan: 'object' } },
    ],
    triggers: [
      { key: 'new_subscription', name: 'New Subscription', description: 'Triggered when a new Stripe subscription is created', outputs: { id: 'string', customerId: 'string', status: 'string', priceId: 'string', quantity: 'number', currentPeriodStart: 'number', currentPeriodEnd: 'number', cancelAt: 'number', cancelAtPeriodEnd: 'boolean', created: 'number' } },
    ],
    inputFields: [],
  },
  {
    key: 'supabase',
    name: 'Supabase',
    description: 'Query, insert, update, and delete rows in Supabase tables; call RPC functions',
    category: 'database',
    logoUrl: '/integrations/supabase.svg',
    isPremium: false,
    authTypes: ['api_key'],
    operations: [
      { key: 'list_rows', name: 'List Rows', description: 'List rows from a Supabase table', inputs: [{ name: 'table', type: 'string', label: 'Table name', required: true }, { name: 'limit', type: 'number', label: 'Limit (max 1000)' }], outputs: { rows: 'array' } },
      { key: 'insert_row', name: 'Insert Row', description: 'Insert a row into a Supabase table. Writes data — put a Human Approval step before this.', inputs: [{ name: 'table', type: 'string', label: 'Table name', required: true }, { name: 'row', type: 'object', label: 'Row data (JSON)', required: true }], outputs: { row: 'object' } },
      { key: 'update_row', name: 'Update Row', description: 'Update a row in a Supabase table. Writes data — put a Human Approval step before this.', inputs: [{ name: 'table', type: 'string', label: 'Table name', required: true }, { name: 'row_id', type: 'string', label: 'Row ID (uuid)', required: true }, { name: 'row', type: 'object', label: 'Updated fields (JSON)', required: true }], outputs: { row: 'object' } },
      { key: 'delete_row', name: 'Delete Row', description: 'Delete a row from a Supabase table. Writes data — put a Human Approval step before this.', inputs: [{ name: 'table', type: 'string', label: 'Table name', required: true }, { name: 'row_id', type: 'string', label: 'Row ID (uuid)', required: true }], outputs: { ok: 'boolean' } },
      { key: 'list_tables', name: 'List Tables', description: 'List tables in the Supabase schema', inputs: [], outputs: { tables: 'array' } },
      { key: 'rpc_call', name: 'RPC Call', description: 'Call a Supabase RPC (PostgreSQL function). Writes data — put a Human Approval step before this.', inputs: [{ name: 'function_name', type: 'string', label: 'Function name', required: true }, { name: 'params', type: 'object', label: 'Parameters (JSON)' }], outputs: { result: 'object' } },
    ],
    triggers: [
      { key: 'new_row', name: 'New Row', description: 'Triggered when a new row is inserted into the configured Supabase table', outputs: { id: 'string', createdAt: 'string' } },
    ],
    inputFields: [{ name: 'site', type: 'string', label: 'Project URL (e.g. https://abc.supabase.co)', required: true, description: 'Your Supabase project base URL' }],
  },
  {
    key: 'smartsheet', name: 'Smartsheet', description: 'Manage sheets, rows, and workspaces in Smartsheet', category: 'productivity', logoUrl: '/integrations/smartsheet.svg', isPremium: false, authTypes: ['bearer_token'],
    operations: [
      { key: 'list_sheets', name: 'List Sheets', description: 'List Smartsheet sheets', inputs: [], outputs: { sheets: 'array' } },
      { key: 'get_sheet', name: 'Get Sheet', description: 'Get a sheet by ID', inputs: [{ name: 'sheet_id', type: 'string', label: 'Sheet ID', required: true }], outputs: { sheet: 'object' } },
      { key: 'add_row', name: 'Add Row', description: 'Add a row to a sheet. Writes data — put a Human Approval step before this.', inputs: [{ name: 'sheet_id', type: 'string', label: 'Sheet ID', required: true }, { name: 'cells', type: 'array', label: 'Cells array (each: {columnId, value})', required: true }], outputs: { row: 'object' } },
      { key: 'update_row', name: 'Update Row', description: 'Update a row. Writes data — put a Human Approval step before this.', inputs: [{ name: 'sheet_id', type: 'string', label: 'Sheet ID', required: true }, { name: 'row_id', type: 'string', label: 'Row ID', required: true }, { name: 'cells', type: 'array', label: 'Cells array', required: true }], outputs: { row: 'object' } },
      { key: 'delete_row', name: 'Delete Row', description: 'Delete a row. Writes data — put a Human Approval step before this.', inputs: [{ name: 'sheet_id', type: 'string', label: 'Sheet ID', required: true }, { name: 'row_id', type: 'string', label: 'Row ID', required: true }], outputs: { ok: 'boolean' } },
      { key: 'list_workspaces', name: 'List Workspaces', description: 'List Smartsheet workspaces', inputs: [], outputs: { workspaces: 'array' } },
    ], triggers: [
      { key: 'new_row', name: 'New Row', description: 'Triggered when a new row is added to a Smartsheet', outputs: { id: 'string', rowNumber: 'number', createdAt: 'string', modifiedAt: 'string', cells: 'array' } },
    ], inputFields: [],
  },
  {
    key: 'coda', name: 'Coda', description: 'Manage Coda docs, tables, and rows', category: 'productivity', logoUrl: '/integrations/coda.svg', isPremium: false, authTypes: ['bearer_token'],
    operations: [
      { key: 'list_docs', name: 'List Docs', description: 'List Coda docs', inputs: [], outputs: { docs: 'array' } },
      { key: 'get_doc', name: 'Get Doc', description: 'Get a Coda doc by ID', inputs: [{ name: 'doc_id', type: 'string', label: 'Doc ID', required: true }], outputs: { doc: 'object' } },
      { key: 'list_tables', name: 'List Tables', description: 'List tables in a Coda doc', inputs: [{ name: 'doc_id', type: 'string', label: 'Doc ID', required: true }], outputs: { tables: 'array' } },
      { key: 'list_rows', name: 'List Rows', description: 'List rows in a Coda table', inputs: [{ name: 'doc_id', type: 'string', label: 'Doc ID', required: true }, { name: 'table_id', type: 'string', label: 'Table ID', required: true }], outputs: { rows: 'array' } },
      { key: 'insert_row', name: 'Insert Row', description: 'Insert a row into a Coda table. Writes data — put a Human Approval step before this.', inputs: [{ name: 'doc_id', type: 'string', label: 'Doc ID', required: true }, { name: 'table_id', type: 'string', label: 'Table ID', required: true }, { name: 'row', type: 'object', label: 'Row data (JSON)', required: true }], outputs: { row: 'object' } },
      { key: 'update_row', name: 'Update Row', description: 'Update a row in a Coda table. Writes data — put a Human Approval step before this.', inputs: [{ name: 'doc_id', type: 'string', label: 'Doc ID', required: true }, { name: 'table_id', type: 'string', label: 'Table ID', required: true }, { name: 'row_id', type: 'string', label: 'Row ID', required: true }, { name: 'row', type: 'object', label: 'Updated fields (JSON)', required: true }], outputs: { row: 'object' } },
      { key: 'delete_row', name: 'Delete Row', description: 'Delete a row. Writes data — put a Human Approval step before this.', inputs: [{ name: 'doc_id', type: 'string', label: 'Doc ID', required: true }, { name: 'table_id', type: 'string', label: 'Table ID', required: true }, { name: 'row_id', type: 'string', label: 'Row ID', required: true }], outputs: { ok: 'boolean' } },
    ], triggers: [
      { key: 'new_row', name: 'New Row', description: 'Triggered when a new row is added to a Coda table', outputs: { id: 'string', name: 'string', type: 'string', createdAt: 'string', updatedAt: 'string', values: 'object' } },
    ], inputFields: [],
  },
  {
    key: 'copper_crm', name: 'Copper CRM', description: 'Manage people, companies, and opportunities in Copper CRM', category: 'crm', logoUrl: '/integrations/copper-crm.svg', isPremium: false, authTypes: ['basic_auth'],
    operations: [
      { key: 'list_people', name: 'List People', description: 'List Copper CRM people', inputs: [], outputs: { people: 'array' } },
      { key: 'get_person', name: 'Get Person', description: 'Get a Copper CRM person by ID', inputs: [{ name: 'person_id', type: 'string', label: 'Person ID', required: true }], outputs: { person: 'object' } },
      { key: 'create_person', name: 'Create Person', description: 'Create a person. Writes data — put a Human Approval step before this.', inputs: [{ name: 'name', type: 'string', label: 'Name', required: true }, { name: 'email', type: 'string', label: 'Email' }, { name: 'phone', type: 'string', label: 'Phone' }], outputs: { person: 'object' } },
      { key: 'list_companies', name: 'List Companies', description: 'List Copper CRM companies', inputs: [], outputs: { companies: 'array' } },
      { key: 'create_company', name: 'Create Company', description: 'Create a company. Writes data — put a Human Approval step before this.', inputs: [{ name: 'name', type: 'string', label: 'Company name', required: true }], outputs: { company: 'object' } },
      { key: 'list_opportunities', name: 'List Opportunities', description: 'List Copper CRM opportunities', inputs: [], outputs: { opportunities: 'array' } },
      { key: 'create_opportunity', name: 'Create Opportunity', description: 'Create an opportunity. Writes data — put a Human Approval step before this.', inputs: [{ name: 'name', type: 'string', label: 'Opportunity name', required: true }, { name: 'value', type: 'string', label: 'Value (cents)' }], outputs: { opportunity: 'object' } },
      { key: 'list_activities', name: 'List Activities', description: 'List Copper CRM activities', inputs: [], outputs: { activities: 'array' } },
    ], triggers: [], inputFields: [{ name: 'email', type: 'string', label: 'Copper account email', required: true }, { name: 'password', type: 'string', label: 'Copper API key', required: true }],
  },
  {
    key: 'aircall', name: 'Aircall', description: 'List and manage calls, contacts, and tags in Aircall', category: 'communication', logoUrl: '/integrations/aircall.svg', isPremium: false, authTypes: ['basic_auth'],
    operations: [
      { key: 'list_calls', name: 'List Calls', description: 'List Aircall calls', inputs: [], outputs: { calls: 'array' } },
      { key: 'get_call', name: 'Get Call', description: 'Get an Aircall call by ID', inputs: [{ name: 'call_id', type: 'string', label: 'Call ID', required: true }], outputs: { call: 'object' } },
      { key: 'list_contacts', name: 'List Contacts', description: 'List Aircall contacts', inputs: [], outputs: { contacts: 'array' } },
      { key: 'create_contact', name: 'Create Contact', description: 'Create an Aircall contact. Writes data — put a Human Approval step before this.', inputs: [{ name: 'first_name', type: 'string', label: 'First name' }, { name: 'last_name', type: 'string', label: 'Last name' }, { name: 'phone', type: 'string', label: 'Phone' }], outputs: { contact: 'object' } },
      { key: 'list_users', name: 'List Users', description: 'List Aircall users', inputs: [], outputs: { users: 'array' } },
      { key: 'list_tags', name: 'List Tags', description: 'List Aircall tags', inputs: [], outputs: { tags: 'array' } },
      { key: 'add_tag_to_call', name: 'Add Tag to Call', description: 'Add a tag to a call. Writes data — put a Human Approval step before this.', inputs: [{ name: 'call_id', type: 'string', label: 'Call ID', required: true }, { name: 'tag_id', type: 'string', label: 'Tag ID', required: true }], outputs: { ok: 'boolean' } },
      { key: 'list_numbers', name: 'List Numbers', description: 'List Aircall phone numbers', inputs: [], outputs: { numbers: 'array' } },
    ], triggers: [
      { key: 'new_call', name: 'New Call', description: 'Triggered when a new Aircall call is recorded', outputs: { id: 'string', direction: 'string', status: 'string', startedAt: 'string', endedAt: 'string', duration: 'number', phoneNumber: 'string', contactId: 'number', userId: 'number' } },
    ], inputFields: [],
  },
  {
    key: 'ringcentral', name: 'RingCentral', description: 'List calls, send SMS, and manage messages in RingCentral', category: 'communication', logoUrl: '/integrations/ringcentral.svg', isPremium: false, authTypes: ['bearer_token'],
    operations: [
      { key: 'list_calls', name: 'List Calls', description: 'List RingCentral call log entries', inputs: [], outputs: { calls: 'array' } },
      { key: 'get_call', name: 'Get Call', description: 'Get a RingCentral call log entry by ID', inputs: [{ name: 'call_id', type: 'string', label: 'Call ID', required: true }], outputs: { call: 'object' } },
      { key: 'list_messages', name: 'List Messages', description: 'List RingCentral messages', inputs: [], outputs: { messages: 'array' } },
      { key: 'send_sms', name: 'Send SMS', description: 'Send an SMS via RingCentral. Writes data — put a Human Approval step before this.', inputs: [{ name: 'from', type: 'string', label: 'From (phone number)', required: true }, { name: 'to', type: 'string', label: 'To (phone number)', required: true }, { name: 'text', type: 'string', label: 'Message text', required: true }], outputs: { message: 'object' } },
      { key: 'list_contacts', name: 'List Contacts', description: 'List RingCentral contacts', inputs: [], outputs: { contacts: 'array' } },
      { key: 'list_faxes', name: 'List Faxes', description: 'List RingCentral faxes', inputs: [], outputs: { faxes: 'array' } },
    ], triggers: [
      { key: 'new_call', name: 'New Call', description: 'Triggered when a new RingCentral call is recorded', outputs: { id: 'string', direction: 'string', type: 'string', result: 'string', startTime: 'string', duration: 'number', fromPhoneNumber: 'string', fromName: 'string', toPhoneNumber: 'string', toName: 'string' } },
    ], inputFields: [],
  },
  {
    key: 'onesignal', name: 'OneSignal', description: 'Send push notifications and manage devices in OneSignal', category: 'messaging', logoUrl: '/integrations/onesignal.svg', isPremium: false, authTypes: ['api_key'],
    operations: [
      { key: 'list_notifications', name: 'List Notifications', description: 'List OneSignal notifications', inputs: [], outputs: { notifications: 'array' } },
      { key: 'create_notification', name: 'Create Notification', description: 'Send a push notification. Writes data — put a Human Approval step before this.', inputs: [{ name: 'title', type: 'string', label: 'Title' }, { name: 'body', type: 'string', label: 'Body', required: true }, { name: 'included_segments', type: 'array', label: 'Included segments (e.g. ["Subscribed Users"])' }], outputs: { notification: 'object' } },
      { key: 'get_notification', name: 'Get Notification', description: 'Get a OneSignal notification by ID', inputs: [{ name: 'notification_id', type: 'string', label: 'Notification ID', required: true }], outputs: { notification: 'object' } },
      { key: 'list_devices', name: 'List Devices', description: 'List OneSignal registered devices', inputs: [], outputs: { devices: 'array' } },
      { key: 'add_device', name: 'Add Device', description: 'Register a device. Writes data — put a Human Approval step before this.', inputs: [{ name: 'device_type', type: 'number', label: 'Device type (0=iOS, 1=Android)' }, { name: 'identifier', type: 'string', label: 'Push token' }], outputs: { device: 'object' } },
      { key: 'list_segments', name: 'List Segments', description: 'List OneSignal segments', inputs: [], outputs: { segments: 'array' } },
    ], triggers: [], inputFields: [{ name: 'appId', type: 'string', label: 'OneSignal App ID', required: true }],
  },
  {
    key: 'customer_io', name: 'Customer.io', description: 'Identify customers, track events, and manage segments in Customer.io', category: 'marketing', logoUrl: '/integrations/customer-io.svg', isPremium: false, authTypes: ['basic_auth'],
    operations: [
      { key: 'identify_customer', name: 'Identify Customer', description: 'Create or update a customer. Writes data — put a Human Approval step before this.', inputs: [{ name: 'customer_id', type: 'string', label: 'Customer ID (email or ID)', required: true }, { name: 'attributes', type: 'object', label: 'Customer attributes (JSON)' }], outputs: { ok: 'boolean' } },
      { key: 'track_event', name: 'Track Event', description: 'Track a custom event. Writes data — put a Human Approval step before this.', inputs: [{ name: 'customer_id', type: 'string', label: 'Customer ID', required: true }, { name: 'event_name', type: 'string', label: 'Event name', required: true }, { name: 'properties', type: 'object', label: 'Event properties (JSON)' }], outputs: { ok: 'boolean' } },
      { key: 'delete_customer', name: 'Delete Customer', description: 'Delete a customer. Writes data — put a Human Approval step before this.', inputs: [{ name: 'customer_id', type: 'string', label: 'Customer ID', required: true }], outputs: { ok: 'boolean' } },
      { key: 'add_to_segment', name: 'Add to Segment', description: 'Add customers to a segment. Writes data — put a Human Approval step before this.', inputs: [{ name: 'segment_id', type: 'string', label: 'Segment ID', required: true }, { name: 'customer_ids', type: 'array', label: 'Customer IDs array', required: true }], outputs: { ok: 'boolean' } },
      { key: 'remove_from_segment', name: 'Remove from Segment', description: 'Remove customers from a segment. Writes data — put a Human Approval step before this.', inputs: [{ name: 'segment_id', type: 'string', label: 'Segment ID', required: true }, { name: 'customer_ids', type: 'array', label: 'Customer IDs array', required: true }], outputs: { ok: 'boolean' } },
      { key: 'list_segments', name: 'List Segments', description: 'List Customer.io segments', inputs: [], outputs: { segments: 'array' } },
      { key: 'list_campaigns', name: 'List Campaigns', description: 'List Customer.io campaigns', inputs: [], outputs: { campaigns: 'array' } },
    ], triggers: [
      { key: 'new_event', name: 'New Event', description: 'Triggered when a new workspace event is recorded in Customer.io', outputs: { id: 'string', action: 'string', timestamp: 'number', userId: 'number', serviceAccountId: 'number', data: 'object', changedFrom: 'object', changedTo: 'object' } },
    ], inputFields: [{ name: 'username', type: 'string', label: 'Site ID', required: true }, { name: 'password', type: 'string', label: 'API Key', required: true }],
  },
  {
    key: 'iterable', name: 'Iterable', description: 'Manage users, events, lists, and campaigns in Iterable', category: 'marketing', logoUrl: '/integrations/iterable.svg', isPremium: false, authTypes: ['api_key'],
    operations: [
      { key: 'list_users', name: 'List Users', description: 'List Iterable users', inputs: [], outputs: { users: 'array' } },
      { key: 'get_user', name: 'Get User', description: 'Get an Iterable user by email', inputs: [{ name: 'email', type: 'string', label: 'Email', required: true }], outputs: { user: 'object' } },
      { key: 'update_user', name: 'Update User', description: 'Update a user. Writes data — put a Human Approval step before this.', inputs: [{ name: 'email', type: 'string', label: 'Email', required: true }, { name: 'data_fields', type: 'object', label: 'Data fields (JSON)' }], outputs: { ok: 'boolean' } },
      { key: 'track_event', name: 'Track Event', description: 'Track a custom event. Writes data — put a Human Approval step before this.', inputs: [{ name: 'email', type: 'string', label: 'Email', required: true }, { name: 'event_name', type: 'string', label: 'Event name', required: true }, { name: 'data_fields', type: 'object', label: 'Event data (JSON)' }], outputs: { ok: 'boolean' } },
      { key: 'list_lists', name: 'List Lists', description: 'List Iterable lists', inputs: [], outputs: { lists: 'array' } },
      { key: 'add_to_list', name: 'Add to List', description: 'Subscribe a user to a list. Writes data — put a Human Approval step before this.', inputs: [{ name: 'list_id', type: 'string', label: 'List ID', required: true }, { name: 'email', type: 'string', label: 'Email', required: true }], outputs: { ok: 'boolean' } },
      { key: 'remove_from_list', name: 'Remove from List', description: 'Unsubscribe a user from a list. Writes data — put a Human Approval step before this.', inputs: [{ name: 'list_id', type: 'string', label: 'List ID', required: true }, { name: 'email', type: 'string', label: 'Email', required: true }], outputs: { ok: 'boolean' } },
      { key: 'list_campaigns', name: 'List Campaigns', description: 'List Iterable campaigns', inputs: [], outputs: { campaigns: 'array' } },
    ], triggers: [
      { key: 'new_list', name: 'New List', description: 'Triggered when a new static list is created in Iterable', outputs: { id: 'string', name: 'string', description: 'string', listType: 'string', createdAt: 'number', updatedAt: 'number' } },
    ], inputFields: [],
  },
  {
    key: 'getresponse', name: 'GetResponse', description: 'Manage contacts, campaigns, and newsletters in GetResponse', category: 'marketing', logoUrl: '/integrations/getresponse.svg', isPremium: false, authTypes: ['api_key'],
    operations: [
      { key: 'list_contacts', name: 'List Contacts', description: 'List GetResponse contacts', inputs: [], outputs: { contacts: 'array' } },
      { key: 'get_contact', name: 'Get Contact', description: 'Get a GetResponse contact by ID', inputs: [{ name: 'contact_id', type: 'string', label: 'Contact ID', required: true }], outputs: { contact: 'object' } },
      { key: 'create_contact', name: 'Create Contact', description: 'Add a contact. Writes data — put a Human Approval step before this.', inputs: [{ name: 'email', type: 'string', label: 'Email', required: true }, { name: 'name', type: 'string', label: 'Name' }, { name: 'campaign_id', type: 'string', label: 'Campaign ID' }], outputs: { contact: 'object' } },
      { key: 'update_contact', name: 'Update Contact', description: 'Update a contact. Writes data — put a Human Approval step before this.', inputs: [{ name: 'contact_id', type: 'string', label: 'Contact ID', required: true }, { name: 'name', type: 'string', label: 'Name' }, { name: 'email', type: 'string', label: 'Email' }], outputs: { contact: 'object' } },
      { key: 'list_campaigns', name: 'List Campaigns', description: 'List GetResponse campaigns', inputs: [], outputs: { campaigns: 'array' } },
      { key: 'list_newsletters', name: 'List Newsletters', description: 'List GetResponse newsletters', inputs: [], outputs: { newsletters: 'array' } },
      { key: 'send_newsletter', name: 'Send Newsletter', description: 'Send a newsletter. Writes data — put a Human Approval step before this.', inputs: [{ name: 'name', type: 'string', label: 'Newsletter name', required: true }, { name: 'subject', type: 'string', label: 'Subject', required: true }, { name: 'campaign_id', type: 'string', label: 'Campaign ID', required: true }], outputs: { newsletter: 'object' } },
      { key: 'list_autoresponders', name: 'List Autoresponders', description: 'List GetResponse autoresponders', inputs: [], outputs: { autoresponders: 'array' } },
    ], triggers: [
      { key: 'new_subscriber', name: 'New Subscriber', description: 'Triggered when a new GetResponse contact is created', outputs: { id: 'string', email: 'string', name: 'string', campaignId: 'string', origin: 'string', createdOn: 'string' } },
    ], inputFields: [],
  },
  {
    key: 'omnisend', name: 'Omnisend', description: 'Manage contacts, orders, and events in Omnisend', category: 'marketing', logoUrl: '/integrations/omnisend.svg', isPremium: false, authTypes: ['api_key'],
    operations: [
      { key: 'list_contacts', name: 'List Contacts', description: 'List Omnisend contacts', inputs: [], outputs: { contacts: 'array' } },
      { key: 'get_contact', name: 'Get Contact', description: 'Get an Omnisend contact by ID', inputs: [{ name: 'contact_id', type: 'string', label: 'Contact ID', required: true }], outputs: { contact: 'object' } },
      { key: 'create_contact', name: 'Create Contact', description: 'Create a contact. Writes data — put a Human Approval step before this.', inputs: [{ name: 'email', type: 'string', label: 'Email', required: true }, { name: 'first_name', type: 'string', label: 'First name' }, { name: 'last_name', type: 'string', label: 'Last name' }], outputs: { contact: 'object' } },
      { key: 'list_carts', name: 'List Carts', description: 'List Omnisend carts', inputs: [], outputs: { carts: 'array' } },
      { key: 'list_orders', name: 'List Orders', description: 'List Omnisend orders', inputs: [], outputs: { orders: 'array' } },
      { key: 'create_order', name: 'Create Order', description: 'Create an order. Writes data — put a Human Approval step before this.', inputs: [{ name: 'order_id', type: 'string', label: 'Order ID', required: true }, { name: 'email', type: 'string', label: 'Email', required: true }, { name: 'total', type: 'number', label: 'Total amount' }], outputs: { order: 'object' } },
      { key: 'list_products', name: 'List Products', description: 'List Omnisend products', inputs: [], outputs: { products: 'array' } },
      { key: 'trigger_event', name: 'Trigger Event', description: 'Trigger a custom event. Writes data — put a Human Approval step before this.', inputs: [{ name: 'event_name', type: 'string', label: 'Event name', required: true }, { name: 'email', type: 'string', label: 'Email', required: true }, { name: 'properties', type: 'object', label: 'Event properties (JSON)' }], outputs: { ok: 'boolean' } },
    ], triggers: [], inputFields: [],
  },
  {
    key: 'gotowebinar', name: 'GoToWebinar', description: 'List webinars, sessions, attendees, and registrants in GoToWebinar', category: 'productivity', logoUrl: '/integrations/gotowebinar.svg', isPremium: false, authTypes: ['bearer_token'],
    operations: [
      { key: 'list_webinars', name: 'List Webinars', description: 'List GoToWebinar webinars', inputs: [], outputs: { webinars: 'array' } },
      { key: 'get_webinar', name: 'Get Webinar', description: 'Get a webinar by key', inputs: [{ name: 'webinar_key', type: 'string', label: 'Webinar Key', required: true }], outputs: { webinar: 'object' } },
      { key: 'list_sessions', name: 'List Sessions', description: 'List sessions for a webinar', inputs: [{ name: 'webinar_key', type: 'string', label: 'Webinar Key', required: true }], outputs: { sessions: 'array' } },
      { key: 'list_attendees', name: 'List Attendees', description: 'List attendees for a webinar session', inputs: [{ name: 'webinar_key', type: 'string', label: 'Webinar Key', required: true }, { name: 'session_key', type: 'string', label: 'Session Key', required: true }], outputs: { attendees: 'array' } },
      { key: 'list_registrants', name: 'List Registrants', description: 'List registrants for a webinar', inputs: [{ name: 'webinar_key', type: 'string', label: 'Webinar Key', required: true }], outputs: { registrants: 'array' } },
      { key: 'create_registrant', name: 'Create Registrant', description: 'Register someone for a webinar. Writes data — put a Human Approval step before this.', inputs: [{ name: 'webinar_key', type: 'string', label: 'Webinar Key', required: true }, { name: 'first_name', type: 'string', label: 'First name', required: true }, { name: 'last_name', type: 'string', label: 'Last name', required: true }, { name: 'email', type: 'string', label: 'Email', required: true }], outputs: { registrant: 'object' } },
    ], triggers: [], inputFields: [{ name: 'organizer_key', type: 'string', label: 'Organizer Key', required: true, description: 'Your GoToWebinar organizer key' }],
  },
  {
    key: 'pandadoc', name: 'PandaDoc', description: 'List documents, create from templates, and send for signature in PandaDoc', category: 'productivity', logoUrl: '/integrations/pandadoc.svg', isPremium: false, authTypes: ['api_key'],
    operations: [
      { key: 'list_documents', name: 'List Documents', description: 'List PandaDoc documents', inputs: [], outputs: { documents: 'array' } },
      { key: 'get_document', name: 'Get Document', description: 'Get a PandaDoc document by ID', inputs: [{ name: 'document_id', type: 'string', label: 'Document ID', required: true }], outputs: { document: 'object' } },
      { key: 'list_templates', name: 'List Templates', description: 'List PandaDoc templates', inputs: [], outputs: { templates: 'array' } },
      { key: 'create_document_from_template', name: 'Create Document from Template', description: 'Create a document from a template. Writes data — put a Human Approval step before this.', inputs: [{ name: 'template_id', type: 'string', label: 'Template ID', required: true }, { name: 'name', type: 'string', label: 'Document name', required: true }, { name: 'recipients', type: 'array', label: 'Recipients array (each: {email, first_name, last_name})', required: true }], outputs: { document: 'object' } },
      { key: 'send_document', name: 'Send Document', description: 'Send a document for signature. Writes data — put a Human Approval step before this.', inputs: [{ name: 'document_id', type: 'string', label: 'Document ID', required: true }, { name: 'subject', type: 'string', label: 'Email subject' }, { name: 'message', type: 'string', label: 'Email message' }], outputs: { ok: 'boolean' } },
      { key: 'list_recipients', name: 'List Recipients', description: 'List recipients of a document', inputs: [{ name: 'document_id', type: 'string', label: 'Document ID', required: true }], outputs: { recipients: 'array' } },
      { key: 'create_document_link', name: 'Create Document Link', description: 'Create a viewing session link. Writes data — put a Human Approval step before this.', inputs: [{ name: 'document_id', type: 'string', label: 'Document ID', required: true }], outputs: { link: 'string' } },
    ], triggers: [], inputFields: [],
  },
  {
    key: 'outreach', name: 'Outreach', description: 'Manage prospects, sequences, accounts, and tasks in Outreach', category: 'crm', logoUrl: '/integrations/outreach.svg', isPremium: false, authTypes: ['bearer_token'],
    operations: [
      { key: 'list_prospects', name: 'List Prospects', description: 'List Outreach prospects', inputs: [], outputs: { prospects: 'array' } },
      { key: 'get_prospect', name: 'Get Prospect', description: 'Get an Outreach prospect by ID', inputs: [{ name: 'prospect_id', type: 'string', label: 'Prospect ID', required: true }], outputs: { prospect: 'object' } },
      { key: 'create_prospect', name: 'Create Prospect', description: 'Create a prospect. Writes data — put a Human Approval step before this.', inputs: [{ name: 'first_name', type: 'string', label: 'First name' }, { name: 'last_name', type: 'string', label: 'Last name' }, { name: 'email', type: 'array', label: 'Emails array' }], outputs: { prospect: 'object' } },
      { key: 'update_prospect', name: 'Update Prospect', description: 'Update a prospect. Writes data — put a Human Approval step before this.', inputs: [{ name: 'prospect_id', type: 'string', label: 'Prospect ID', required: true }, { name: 'first_name', type: 'string', label: 'First name' }, { name: 'last_name', type: 'string', label: 'Last name' }], outputs: { prospect: 'object' } },
      { key: 'list_sequences', name: 'List Sequences', description: 'List Outreach sequences', inputs: [], outputs: { sequences: 'array' } },
      { key: 'list_accounts', name: 'List Accounts', description: 'List Outreach accounts', inputs: [], outputs: { accounts: 'array' } },
      { key: 'create_account', name: 'Create Account', description: 'Create an account. Writes data — put a Human Approval step before this.', inputs: [{ name: 'name', type: 'string', label: 'Company name', required: true }], outputs: { account: 'object' } },
      { key: 'list_tasks', name: 'List Tasks', description: 'List Outreach tasks', inputs: [], outputs: { tasks: 'array' } },
    ], triggers: [
      { key: 'new_prospect', name: 'New Prospect', description: 'Triggered when a new prospect is created in Outreach', outputs: { id: 'string', firstName: 'string', lastName: 'string', companyName: 'string', emails: 'array', createdAt: 'string' } },
    ], inputFields: [],
  },
  {
    key: 'aha', name: 'Aha!', description: 'Manage ideas, features, releases, and products in Aha! product management', category: 'productivity', logoUrl: '/integrations/aha.svg', isPremium: false, authTypes: ['bearer_token'],
    operations: [
      { key: 'list_ideas', name: 'List Ideas', description: 'List ideas in a product', inputs: [{ name: 'product_id', type: 'string', label: 'Product ID', required: true }], outputs: { ideas: 'array' } },
      { key: 'get_idea', name: 'Get Idea', description: 'Get an Aha! idea by ID', inputs: [{ name: 'idea_id', type: 'string', label: 'Idea ID', required: true }], outputs: { idea: 'object' } },
      { key: 'create_idea', name: 'Create Idea', description: 'Create an idea. Writes data — put a Human Approval step before this.', inputs: [{ name: 'product_id', type: 'string', label: 'Product ID', required: true }, { name: 'name', type: 'string', label: 'Idea name', required: true }, { name: 'description', type: 'string', label: 'Description' }], outputs: { idea: 'object' } },
      { key: 'list_features', name: 'List Features', description: 'List features in a product', inputs: [{ name: 'product_id', type: 'string', label: 'Product ID', required: true }], outputs: { features: 'array' } },
      { key: 'list_releases', name: 'List Releases', description: 'List releases in a product', inputs: [{ name: 'product_id', type: 'string', label: 'Product ID', required: true }], outputs: { releases: 'array' } },
      { key: 'list_products', name: 'List Products', description: 'List Aha! products', inputs: [], outputs: { products: 'array' } },
      { key: 'list_users', name: 'List Users', description: 'List users in a product', inputs: [{ name: 'product_id', type: 'string', label: 'Product ID', required: true }], outputs: { users: 'array' } },
    ], triggers: [], inputFields: [],
  },
  {
    key: 'webflow', name: 'Webflow', description: 'Manage sites, collections, CMS items, and orders in Webflow', category: 'ecommerce', logoUrl: '/integrations/webflow.svg', isPremium: false, authTypes: ['bearer_token'],
    operations: [
      { key: 'list_sites', name: 'List Sites', description: 'List Webflow sites', inputs: [], outputs: { sites: 'array' } },
      { key: 'get_site', name: 'Get Site', description: 'Get a Webflow site by ID', inputs: [{ name: 'site_id', type: 'string', label: 'Site ID', required: true }], outputs: { site: 'object' } },
      { key: 'list_collections', name: 'List Collections', description: 'List CMS collections for a site', inputs: [{ name: 'site_id', type: 'string', label: 'Site ID', required: true }], outputs: { collections: 'array' } },
      { key: 'list_collection_items', name: 'List Collection Items', description: 'List items in a CMS collection', inputs: [{ name: 'collection_id', type: 'string', label: 'Collection ID', required: true }], outputs: { items: 'array' } },
      { key: 'create_collection_item', name: 'Create Collection Item', description: 'Create a CMS collection item. Writes data — put a Human Approval step before this.', inputs: [{ name: 'collection_id', type: 'string', label: 'Collection ID', required: true }, { name: 'fields', type: 'object', label: 'Field values (JSON)', required: true }], outputs: { item: 'object' } },
      { key: 'update_collection_item', name: 'Update Collection Item', description: 'Update a CMS item. Writes data — put a Human Approval step before this.', inputs: [{ name: 'collection_id', type: 'string', label: 'Collection ID', required: true }, { name: 'item_id', type: 'string', label: 'Item ID', required: true }, { name: 'fields', type: 'object', label: 'Updated fields (JSON)', required: true }], outputs: { item: 'object' } },
      { key: 'delete_collection_item', name: 'Delete Collection Item', description: 'Delete a CMS item. Writes data — put a Human Approval step before this.', inputs: [{ name: 'collection_id', type: 'string', label: 'Collection ID', required: true }, { name: 'item_id', type: 'string', label: 'Item ID', required: true }], outputs: { ok: 'boolean' } },
      { key: 'list_orders', name: 'List Orders', description: 'List Webflow ecommerce orders', inputs: [{ name: 'site_id', type: 'string', label: 'Site ID', required: true }], outputs: { orders: 'array' } },
    ], triggers: [
      { key: 'new_collection_item', name: 'New Collection Item', description: 'Triggered when a new item is added to a Webflow collection', outputs: { id: 'string', name: 'string', slug: 'string', archived: 'boolean', draft: 'boolean', createdOn: 'string', updatedOn: 'string', fieldData: 'object' } },
    ], inputFields: [],
  },
  {
    key: 'outlook', name: 'Microsoft Outlook', description: 'Send mail, read messages, and manage calendar events in Microsoft 365 via the Graph API', category: 'communication', logoUrl: '/integrations/outlook.svg', isPremium: false, authTypes: ['oauth2'],
    operations: [
      { key: 'send_mail', name: 'Send Mail', description: 'Send an email from the connected mailbox. Writes data — put a Human Approval step before this.', inputs: [{ name: 'to', type: 'array', label: 'To (email addresses)', required: true }, { name: 'subject', type: 'string', label: 'Subject', required: true }, { name: 'body', type: 'string', label: 'Body', required: true }, { name: 'body_type', type: 'select', label: 'Body type', options: ['HTML', 'Text'] }, { name: 'cc', type: 'array', label: 'Cc' }, { name: 'bcc', type: 'array', label: 'Bcc' }, { name: 'save_to_sent_items', type: 'boolean', label: 'Save to Sent Items' }], outputs: { sent: 'boolean' } },
      { key: 'list_messages', name: 'List Messages', description: 'List recent messages from a mailbox folder', inputs: [{ name: 'folder', type: 'string', label: 'Folder (default inbox)' }, { name: 'limit', type: 'number', label: 'Limit (max 50)' }], outputs: { messages: 'array' } },
      { key: 'get_message', name: 'Get Message', description: 'Get a single message by id, including its body', inputs: [{ name: 'message_id', type: 'string', label: 'Message ID', required: true }], outputs: { message: 'object' } },
      { key: 'list_events', name: 'List Events', description: 'List upcoming calendar events', inputs: [{ name: 'limit', type: 'number', label: 'Limit (max 50)' }], outputs: { events: 'array' } },
      { key: 'create_event', name: 'Create Event', description: 'Create a calendar event, optionally inviting attendees and adding a Teams meeting. Writes data — put a Human Approval step before this.', inputs: [{ name: 'subject', type: 'string', label: 'Title', required: true }, { name: 'start', type: 'string', label: 'Start (ISO 8601)', required: true }, { name: 'end', type: 'string', label: 'End (ISO 8601)', required: true }, { name: 'timezone', type: 'string', label: 'Time zone' }, { name: 'attendees', type: 'array', label: 'Attendee emails' }, { name: 'location', type: 'string', label: 'Location' }, { name: 'body', type: 'string', label: 'Description' }, { name: 'teams_meeting', type: 'boolean', label: 'Add Teams meeting' }], outputs: { eventId: 'string', onlineMeeting: 'object' } },
    ],
    triggers: [
      { key: 'new_email', name: 'New Email', description: 'Checks the inbox for new mail every few minutes and starts the workflow once per message', outputs: { id: 'string', subject: 'string', from: 'string', to: 'array', receivedAt: 'string', preview: 'string', hasAttachments: 'boolean' } },
    ],
    inputFields: [],
  },
  {
    key: 'whatsapp', name: 'WhatsApp Business', description: 'Send WhatsApp messages through the Meta WhatsApp Business Cloud API', category: 'messaging', logoUrl: '/integrations/whatsapp.svg', isPremium: false, authTypes: ['api_key'],
    operations: [
      { key: 'send_text', name: 'Send Text Message', description: 'Send a free-form WhatsApp text message. Writes data — put a Human Approval step before this.', inputs: [{ name: 'to', type: 'string', label: 'To (international format)', required: true }, { name: 'text', type: 'string', label: 'Message', required: true }, { name: 'phone_number_id', type: 'string', label: 'Phone number ID (or on credential)' }], outputs: { messageId: 'string' } },
      { key: 'send_template', name: 'Send Template Message', description: 'Send an approved template with variables — required outside the 24-hour service window. Writes data — put a Human Approval step before this.', inputs: [{ name: 'to', type: 'string', label: 'To (international format)', required: true }, { name: 'template', type: 'string', label: 'Template name', required: true }, { name: 'language', type: 'string', label: 'Template language code' }, { name: 'body_params', type: 'array', label: 'Body variable values' }, { name: 'phone_number_id', type: 'string', label: 'Phone number ID (or on credential)' }], outputs: { messageId: 'string' } },
      { key: 'get_phone_numbers', name: 'Get Phone Numbers', description: 'List business phone numbers registered to the WhatsApp Business Account', inputs: [{ name: 'waba_id', type: 'string', label: 'WABA ID (or on credential)' }], outputs: { phoneNumbers: 'array' } },
      { key: 'list_templates', name: 'List Templates', description: 'List approved message templates', inputs: [{ name: 'waba_id', type: 'string', label: 'WABA ID (or on credential)' }, { name: 'limit', type: 'number', label: 'Limit' }], outputs: { templates: 'array' } },
    ],
    triggers: [],
    inputFields: [
      { name: 'phone_number_id', type: 'string', label: 'Phone number ID', description: 'The sender phone number id from the WhatsApp Cloud API setup' },
      { name: 'waba_id', type: 'string', label: 'WhatsApp Business Account ID' },
    ],
  },
  {
    key: 'posthog', name: 'PostHog', description: 'Capture events and query events, persons, feature flags, cohorts and insights in PostHog', category: 'analytics', logoUrl: '/integrations/posthog.svg', isPremium: false, authTypes: ['api_key'],
    operations: [
      { key: 'capture_event', name: 'Capture Event', description: 'Send an event using the project token. Requires project_token on the credential or input.', inputs: [{ name: 'project_token', type: 'string', label: 'Project Token (or on credential)', required: true }, { name: 'event', type: 'string', label: 'Event name', required: true }, { name: 'distinct_id', type: 'string', label: 'Distinct ID', required: true }, { name: 'properties', type: 'object', label: 'Event properties' }], outputs: { status: 'string' } },
      { key: 'run_query', name: 'Run HogQL Query', description: 'Run a read-only HogQL query against the project', inputs: [{ name: 'project_id', type: 'string', label: 'Project ID (or on credential)' }, { name: 'query', type: 'string', label: 'HogQL query', required: true }], outputs: { results: 'object' } },
      { key: 'list_events', name: 'List Events', description: 'List raw events captured for the project (most recent first)', inputs: [{ name: 'project_id', type: 'string', label: 'Project ID (or on credential)' }, { name: 'limit', type: 'number', label: 'Limit (max 100)' }, { name: 'event', type: 'string', label: 'Filter by event name' }, { name: 'distinct_id', type: 'string', label: 'Filter by distinct id' }], outputs: { events: 'array', nextCursor: 'string' } },
      { key: 'list_persons', name: 'List Persons', description: 'List persons (identified users) in the project', inputs: [{ name: 'project_id', type: 'string', label: 'Project ID (or on credential)' }, { name: 'limit', type: 'number', label: 'Limit (max 100)' }, { name: 'search', type: 'string', label: 'Search query' }], outputs: { persons: 'array', nextCursor: 'string' } },
      { key: 'get_person', name: 'Get Person', description: 'Get a person by PostHog person id or distinct_id', inputs: [{ name: 'project_id', type: 'string', label: 'Project ID (or on credential)' }, { name: 'person_id', type: 'string', label: 'Person ID' }, { name: 'distinct_id', type: 'string', label: 'Distinct ID' }], outputs: { person: 'object' } },
      { key: 'list_feature_flags', name: 'List Feature Flags', description: 'List feature flags in the project', inputs: [{ name: 'project_id', type: 'string', label: 'Project ID (or on credential)' }, { name: 'limit', type: 'number', label: 'Limit (max 100)' }], outputs: { feature_flags: 'array', nextCursor: 'string' } },
      { key: 'create_feature_flag', name: 'Create Feature Flag', description: 'Create a feature flag. Writes data — put a Human Approval step before this.', inputs: [{ name: 'project_id', type: 'string', label: 'Project ID (or on credential)' }, { name: 'key', type: 'string', label: 'Flag key', required: true }, { name: 'name', type: 'string', label: 'Flag name' }, { name: 'rollout_percentage', type: 'number', label: 'Rollout percentage' }, { name: 'filters', type: 'object', label: 'Targeting filters' }], outputs: { feature_flag: 'object' } },
      { key: 'list_cohorts', name: 'List Cohorts', description: 'List cohorts (static and dynamic) in the project', inputs: [{ name: 'project_id', type: 'string', label: 'Project ID (or on credential)' }, { name: 'limit', type: 'number', label: 'Limit (max 100)' }], outputs: { cohorts: 'array', nextCursor: 'string' } },
      { key: 'list_insights', name: 'List Insights', description: 'List saved insights in the project', inputs: [{ name: 'project_id', type: 'string', label: 'Project ID (or on credential)' }, { name: 'limit', type: 'number', label: 'Limit (max 100)' }, { name: 'search', type: 'string', label: 'Search query' }], outputs: { insights: 'array', nextCursor: 'string' } },
      { key: 'get_insight', name: 'Get Insight', description: 'Retrieve a saved insight by id', inputs: [{ name: 'project_id', type: 'string', label: 'Project ID (or on credential)' }, { name: 'insight_id', type: 'string', label: 'Insight ID', required: true }], outputs: { insight: 'object' } },
    ],
    triggers: [
      { key: 'new_event', name: 'New Event', description: 'Triggered when a new event is captured in PostHog', outputs: { id: 'string', event: 'string', distinctId: 'string', timestamp: 'string' } },
    ],
    inputFields: [
      { name: 'host', type: 'select', label: 'Region', options: ['https://us.posthog.com', 'https://eu.posthog.com'] },
      { name: 'project_id', type: 'string', label: 'Project ID', description: 'Numeric project id from the PostHog project settings URL' },
      { name: 'project_token', type: 'string', label: 'Project Token', description: 'Used only for capture_event ingestion' },
    ],
  },
  {
    key: 'zoho_books', name: 'Zoho Books', description: 'Manage Zoho Books invoices and customers', category: 'accounting', logoUrl: '/integrations/zoho-books.svg', isPremium: false, authTypes: ['oauth2'],
    operations: [
      { key: 'list_invoices', name: 'List Invoices', description: 'List invoices in the organization', inputs: [{ name: 'per_page', type: 'number', label: 'Per page (max 200)' }, { name: 'organization_id', type: 'string', label: 'Organization ID (or on credential)' }], outputs: { invoices: 'array' } },
      { key: 'get_invoice', name: 'Get Invoice', description: 'Get an invoice by id', inputs: [{ name: 'invoice_id', type: 'string', label: 'Invoice ID', required: true }, { name: 'organization_id', type: 'string', label: 'Organization ID (or on credential)' }], outputs: { invoice: 'object' } },
      { key: 'create_invoice', name: 'Create Invoice', description: 'Create an invoice for a customer. Writes data — put a Human Approval step before this.', inputs: [{ name: 'customer_id', type: 'string', label: 'Customer ID', required: true }, { name: 'line_items', type: 'array', label: 'Line items', required: true }, { name: 'invoice_number', type: 'string', label: 'Invoice number' }, { name: 'notes', type: 'string', label: 'Notes' }, { name: 'organization_id', type: 'string', label: 'Organization ID (or on credential)' }], outputs: { invoiceId: 'string', number: 'string' } },
      { key: 'list_customers', name: 'List Customers', description: 'List customers (contacts) in the organization', inputs: [{ name: 'per_page', type: 'number', label: 'Per page (max 200)' }, { name: 'organization_id', type: 'string', label: 'Organization ID (or on credential)' }], outputs: { customers: 'array' } },
    ],
    triggers: [],
    inputFields: [
      { name: 'organization_id', type: 'string', label: 'Organization ID', description: 'Zoho Books organization id from the settings URL' },
    ],
  },
  {
    key: 'attentive', name: 'Attentive', description: 'Check subscription eligibility, upsert subscriber attributes and consent, and send custom events', category: 'messaging', logoUrl: '/integrations/attentive.svg', isPremium: false, authTypes: ['api_key', 'oauth2', 'bearer_token'],
    operations: [
      { key: 'get_subscriptions', name: 'Get Subscriber Subscriptions', description: 'Check subscription eligibility by phone or email', inputs: [{ name: 'phone', type: 'string', label: 'Phone (E.164)' }, { name: 'email', type: 'string', label: 'Email' }], outputs: { subscriptions: 'object' } },
      { key: 'upsert_subscriber', name: 'Create or Update Subscriber', description: 'Create or update subscriber attributes and consent subscriptions. Writes data — put a Human Approval step before this.', inputs: [{ name: 'phone', type: 'string', label: 'Phone (E.164)' }, { name: 'email', type: 'string', label: 'Email' }, { name: 'identifiers', type: 'object', label: 'Other identifiers' }, { name: 'attributes', type: 'object', label: 'Subscriber attributes' }, { name: 'subscriptions', type: 'array', label: 'Consent subscriptions (signUpSourceId and TEXT or EMAIL)' }], outputs: { result: 'object' } },
      { key: 'send_event', name: 'Send Custom Event', description: 'Send a user action to Attentive Custom Events for segment and journey triggers. Writes data — put a Human Approval step before this.', inputs: [{ name: 'type', type: 'string', label: 'Event type', required: true }, { name: 'user', type: 'object', label: 'User identifiers (phone, email, clientUserId)' }, { name: 'phone', type: 'string', label: 'Phone (E.164)' }, { name: 'email', type: 'string', label: 'Email' }, { name: 'client_user_id', type: 'string', label: 'Client user ID' }, { name: 'properties', type: 'object', label: 'Event properties' }, { name: 'external_event_id', type: 'string', label: 'External event ID' }, { name: 'occurred_at', type: 'string', label: 'Occurred at (RFC 3339)' }], outputs: { result: 'object' } },
    ], triggers: [
      { key: 'new_subscriber', name: 'New Subscriber', description: 'Triggered when a new subscriber is added in Attentive', outputs: { id: 'string', email: 'string', phone: 'string', createdAt: 'string' } },
    ], inputFields: [],
  },
  {
    key: 'front', name: 'Front', description: 'List conversations and contacts, manage inboxes, and reply in the Front shared inbox', category: 'communication', logoUrl: '/integrations/front.svg', isPremium: false, authTypes: ['api_key', 'bearer_token'],
    operations: [
      { key: 'list_conversations', name: 'List Conversations', description: 'List conversations in the shared inbox', inputs: [{ name: 'limit', type: 'number', label: 'Limit (max 100)' }, { name: 'inbox_id', type: 'string', label: 'Inbox ID' }, { name: 'q', type: 'string', label: 'Search query' }, { name: 'page_token', type: 'string', label: 'Page token' }], outputs: { conversations: 'array', next: 'string' } },
      { key: 'get_conversation', name: 'Get Conversation', description: 'Get a single Front conversation by id', inputs: [{ name: 'conversation_id', type: 'string', label: 'Conversation ID', required: true }], outputs: { conversation: 'object' } },
      { key: 'list_contacts', name: 'List Contacts', description: 'List Front contacts', inputs: [{ name: 'limit', type: 'number', label: 'Limit (max 100)' }, { name: 'page_token', type: 'string', label: 'Page token' }], outputs: { contacts: 'array', next: 'string' } },
      { key: 'create_contact', name: 'Create Contact', description: 'Create a Front contact. Writes data — put a Human Approval step before this.', inputs: [{ name: 'handles', type: 'array', label: 'Handles (array of {handle, source})', required: true }, { name: 'name', type: 'string', label: 'Name' }, { name: 'description', type: 'string', label: 'Description' }, { name: 'custom_fields', type: 'object', label: 'Custom fields' }], outputs: { contact: 'object' } },
      { key: 'update_contact', name: 'Update Contact', description: 'Update a Front contact by id. Add handles with the dedicated Add Contact Handle operation. Writes data — put a Human Approval step before this.', inputs: [{ name: 'contact_id', type: 'string', label: 'Contact ID', required: true }, { name: 'name', type: 'string', label: 'Name' }, { name: 'description', type: 'string', label: 'Description' }, { name: 'custom_fields', type: 'object', label: 'Custom fields' }], outputs: { contact: 'object' } },
      { key: 'add_contact_handle', name: 'Add Contact Handle', description: 'Add a handle to a Front contact using the dedicated API endpoint. Writes data — put a Human Approval step before this.', inputs: [{ name: 'contact_id', type: 'string', label: 'Contact ID', required: true }, { name: 'handle', type: 'string', label: 'Email, phone, or social handle', required: true }, { name: 'source', type: 'select', label: 'Handle source', options: ['email', 'phone', 'twitter', 'facebook', 'intercom', 'front_chat', 'custom'], required: true }], outputs: { contact_id: 'string', handle: 'string', source: 'string', added: 'boolean' } },
      { key: 'list_inboxes', name: 'List Inboxes', description: 'List Front inboxes', inputs: [{ name: 'limit', type: 'number', label: 'Limit (max 100)' }, { name: 'page_token', type: 'string', label: 'Page token' }], outputs: { inboxes: 'array', next: 'string' } },
      { key: 'send_message', name: 'Send Message', description: 'Send a message into a Front conversation. Writes data — put a Human Approval step before this.', inputs: [{ name: 'conversation_id', type: 'string', label: 'Conversation ID', required: true }, { name: 'body', type: 'string', label: 'Message body', required: true }, { name: 'to', type: 'array', label: 'To recipients' }, { name: 'cc', type: 'array', label: 'CC recipients' }, { name: 'bcc', type: 'array', label: 'BCC recipients' }, { name: 'subject', type: 'string', label: 'Subject' }, { name: 'attachments', type: 'array', label: 'Attachment IDs' }], outputs: { message: 'object' } },
    ], triggers: [
      { key: 'new_conversation', name: 'New Conversation', description: 'Triggered when a new conversation is created in Front', outputs: { id: 'string', status: 'string', subject: 'string', createdAt: 'string', updatedAt: 'string' } },
    ], inputFields: [],
  },
  {
    key: 'podium', name: 'Podium', description: 'Manage contacts, locations, conversations, messages, and reviews using Podium v4', category: 'messaging', logoUrl: '/integrations/podium.svg', isPremium: false, authTypes: ['oauth2', 'bearer_token'],
    operations: [
      { key: 'list_contacts', name: 'List Contacts', description: 'List Podium contacts with cursor pagination', inputs: [{ name: 'limit', type: 'number', label: 'Limit (max 100)' }, { name: 'cursor', type: 'string', label: 'Cursor' }, { name: 'updated_at', type: 'string', label: 'Updated since' }], outputs: { contacts: 'array', nextCursor: 'string' } },
      { key: 'get_contact', name: 'Get Contact', description: 'Get a Podium contact by uid, email, or phone', inputs: [{ name: 'identifier', type: 'string', label: 'UID, email, or phone', required: true }], outputs: { contact: 'object' } },
      { key: 'create_contact', name: 'Create Contact', description: 'Create a Podium contact. Writes data — put a Human Approval step before this.', inputs: [{ name: 'name', type: 'string', label: 'Name', required: true }, { name: 'locations', type: 'array', label: 'Location UIDs', required: true }, { name: 'phone_number', type: 'string', label: 'Phone (E.164)' }, { name: 'email', type: 'string', label: 'Email' }, { name: 'attributes', type: 'array', label: 'Attributes' }, { name: 'tags', type: 'array', label: 'Tags' }], outputs: { contact: 'object' } },
      { key: 'update_contact', name: 'Update Contact', description: 'Update a Podium contact. Writes data — put a Human Approval step before this.', inputs: [{ name: 'identifier', type: 'string', label: 'UID, email, or phone', required: true }, { name: 'name', type: 'string', label: 'Name' }, { name: 'email', type: 'string', label: 'Email' }, { name: 'phone_number', type: 'string', label: 'Phone (E.164)' }, { name: 'locations', type: 'array', label: 'Location UIDs' }, { name: 'contact_status', type: 'object', label: 'Contact status' }], outputs: { contact: 'object' } },
      { key: 'list_locations', name: 'List Locations', description: 'List locations accessible to the connected account', inputs: [{ name: 'limit', type: 'number', label: 'Limit (max 100)' }, { name: 'cursor', type: 'string', label: 'Cursor' }, { name: 'search', type: 'string', label: 'Search' }, { name: 'search_fields', type: 'array', label: 'Search fields' }], outputs: { locations: 'array', nextCursor: 'string' } },
      { key: 'list_conversations', name: 'List Conversations', description: 'List Podium conversations with cursor pagination', inputs: [{ name: 'limit', type: 'number', label: 'Limit (max 100)' }, { name: 'cursor', type: 'string', label: 'Cursor' }, { name: 'location_uid', type: 'string', label: 'Location UID' }, { name: 'since', type: 'string', label: 'Since' }, { name: 'order', type: 'select', label: 'Order', options: ['asc', 'desc'] }], outputs: { conversations: 'array', nextCursor: 'string' } },
      { key: 'get_conversation', name: 'Get Conversation', description: 'Get a Podium conversation by UID', inputs: [{ name: 'conversation_uid', type: 'string', label: 'Conversation UID', required: true }], outputs: { conversation: 'object' } },
      { key: 'list_messages', name: 'List Conversation Messages', description: 'List messages in a Podium conversation', inputs: [{ name: 'conversation_uid', type: 'string', label: 'Conversation UID', required: true }, { name: 'limit', type: 'number', label: 'Limit (max 100)' }, { name: 'cursor', type: 'string', label: 'Cursor' }, { name: 'since', type: 'string', label: 'Since' }, { name: 'order', type: 'select', label: 'Order', options: ['asc', 'desc'] }], outputs: { messages: 'array', nextCursor: 'string' } },
      { key: 'send_message', name: 'Send Message', description: 'Send a Podium message to an email or phone channel. Writes data — put a Human Approval step before this.', inputs: [{ name: 'location_uid', type: 'string', label: 'Location UID', required: true }, { name: 'channel_type', type: 'select', label: 'Channel type', options: ['email', 'phone'], required: true }, { name: 'channel_identifier', type: 'string', label: 'Email address or phone', required: true }, { name: 'body', type: 'string', label: 'Message body', required: true }, { name: 'contact_name', type: 'string', label: 'Contact name' }, { name: 'sender_name', type: 'string', label: 'Sender name' }, { name: 'subject', type: 'string', label: 'Email subject' }, { name: 'set_open_inbox', type: 'boolean', label: 'Open inbox after send' }], outputs: { message: 'object' } },
      { key: 'list_reviews', name: 'List Reviews', description: 'List Podium reviews with cursor pagination', inputs: [{ name: 'limit', type: 'number', label: 'Limit (max 100)' }, { name: 'cursor', type: 'string', label: 'Cursor' }], outputs: { reviews: 'array', nextCursor: 'string' } },
    ], triggers: [
      { key: 'new_message', name: 'New Message', description: 'Triggered when a new customer message is received in Podium', outputs: { id: 'string', body: 'string', createdAt: 'string', participantId: 'string' } },
    ], inputFields: [],
  },
  {
    key: 'notion_databases', name: 'Notion Databases', description: 'Query Notion databases, list and create pages, and archive pages', category: 'productivity', logoUrl: '/integrations/notion.svg', isPremium: false, authTypes: ['bearer_token', 'api_key'],
    operations: [
      { key: 'query_database', name: 'Query Database', description: 'Query a Notion data source (or a database with exactly one data source) with optional filters and sorts', inputs: [{ name: 'data_source_id', type: 'string', label: 'Data Source ID' }, { name: 'database_id', type: 'string', label: 'Database ID (single-source fallback)' }, { name: 'filter', type: 'object', label: 'Filter object' }, { name: 'sorts', type: 'array', label: 'Sorts' }, { name: 'start_cursor', type: 'string', label: 'Pagination cursor' }, { name: 'page_size', type: 'number', label: 'Page size (max 100)' }], outputs: { dataSourceId: 'string', results: 'array', hasMore: 'boolean', nextCursor: 'string' } },
      { key: 'list_databases', name: 'List Databases', description: 'List Notion databases shared with the integration (paginated)', inputs: [{ name: 'page_size', type: 'number', label: 'Page size (max 100)' }, { name: 'start_cursor', type: 'string', label: 'Start cursor' }], outputs: { databases: 'array', hasMore: 'boolean', nextCursor: 'string' } },
      { key: 'get_database', name: 'Get Database', description: 'Retrieve a Notion database by id', inputs: [{ name: 'database_id', type: 'string', label: 'Database ID', required: true }], outputs: { database: 'object' } },
      { key: 'create_page', name: 'Create Page', description: 'Create a new page in a Notion database or as a child of another page. Writes data — put a Human Approval step before this.', inputs: [{ name: 'parent_id', type: 'string', label: 'Parent id (database or page)', required: true }, { name: 'parent_type', type: 'select', label: 'Parent type', options: ['database_id', 'data_source_id', 'page_id'] }, { name: 'properties', type: 'object', label: 'Page properties' }], outputs: { pageId: 'string', url: 'string' } },
      { key: 'update_page', name: 'Update Page', description: 'Update properties or move a Notion page to/from trash. Writes data — put a Human Approval step before this.', inputs: [{ name: 'page_id', type: 'string', label: 'Page ID', required: true }, { name: 'properties', type: 'object', label: 'Properties to update' }, { name: 'in_trash', type: 'boolean', label: 'Move to trash' }], outputs: { pageId: 'string', url: 'string' } },
      { key: 'archive_page', name: 'Archive Page', description: 'Archive (or unarchive) a Notion page. Writes data — put a Human Approval step before this.', inputs: [{ name: 'page_id', type: 'string', label: 'Page ID', required: true }, { name: 'archived', type: 'boolean', label: 'Archive (legacy alias)' }, { name: 'in_trash', type: 'boolean', label: 'Move to trash (true) or restore (false)' }], outputs: { pageId: 'string', archived: 'boolean' } },
    ], triggers: [
      { key: 'new_page', name: 'New Page', description: 'Triggered when a new page is created in a Notion database', outputs: { id: 'string', url: 'string', title: 'string', parentId: 'string', parentType: 'string', createdTime: 'string', lastEditedTime: 'string' } },
    ], inputFields: [],
  },
  {
    key: 'hubspot_deals', name: 'HubSpot Deals', description: 'List, get, create and update HubSpot deals, plus pipelines, stages and owners', category: 'crm', logoUrl: '/integrations/hubspot.svg', isPremium: false, authTypes: ['bearer_token'],
    operations: [
      { key: 'list_deals', name: 'List Deals', description: 'List HubSpot deals with optional property projection and pagination cursor', inputs: [{ name: 'limit', type: 'number', label: 'Limit (max 100)' }, { name: 'after', type: 'string', label: 'Pagination cursor' }, { name: 'properties', type: 'array', label: 'Properties to project' }], outputs: { deals: 'array', hasMore: 'boolean', nextCursor: 'string' } },
      { key: 'get_deal', name: 'Get Deal', description: 'Retrieve a single HubSpot deal by id', inputs: [{ name: 'deal_id', type: 'string', label: 'Deal ID', required: true }], outputs: { deal: 'object' } },
      { key: 'create_deal', name: 'Create Deal', description: 'Create a HubSpot deal. Writes data — put a Human Approval step before this.', inputs: [{ name: 'properties', type: 'object', label: 'Deal properties', required: true }], outputs: { deal: 'object' } },
      { key: 'update_deal', name: 'Update Deal', description: 'Update a HubSpot deal by id. Writes data — put a Human Approval step before this.', inputs: [{ name: 'deal_id', type: 'string', label: 'Deal ID', required: true }, { name: 'properties', type: 'object', label: 'Properties to update', required: true }], outputs: { deal: 'object' } },
      { key: 'list_pipelines', name: 'List Pipelines', description: 'List HubSpot deal pipelines (objectType=deals)', inputs: [{ name: 'object_type', type: 'string', label: 'Object type (default: deals)' }], outputs: { pipelines: 'array' } },
      { key: 'list_deal_stages', name: 'List Deal Stages', description: 'List the deal stages (pipeline stages) of a HubSpot pipeline', inputs: [{ name: 'pipeline_id', type: 'string', label: 'Pipeline ID', required: true }], outputs: { stages: 'array' } },
      { key: 'list_owners', name: 'List Owners', description: 'List HubSpot CRM owners (used to assign deal_owner_id on a deal)', inputs: [{ name: 'email', type: 'string', label: 'Filter by email' }, { name: 'limit', type: 'number', label: 'Limit (max 500)' }], outputs: { owners: 'array', hasMore: 'boolean', nextCursor: 'string' } },
    ], triggers: [
      { key: 'new_deal', name: 'New Deal', description: 'Triggered when a new deal is created in HubSpot', outputs: { id: 'string', dealName: 'string', amount: 'number', dealStage: 'string', createdDate: 'string', closedDate: 'string' } },
    ], inputFields: [],
  },
  {
    key: 'split', name: 'Split', description: 'Manage Split feature flag splits, environments, and traffic types', category: 'developer', logoUrl: '/integrations/split.svg', isPremium: false, authTypes: ['api_key'],
    operations: [
      { key: 'list_environments', name: 'List Environments', description: 'List Split environments for a workspace', inputs: [{ name: 'workspace_id', type: 'string', label: 'Workspace ID (or on credential)' }], outputs: { environments: 'array' } },
      { key: 'list_splits', name: 'List Splits', description: 'List feature flags in a Split workspace', inputs: [{ name: 'workspace_id', type: 'string', label: 'Workspace ID (or on credential)' }, { name: 'limit', type: 'number', label: 'Page size (max 50)' }, { name: 'offset', type: 'number', label: 'Pagination offset' }], outputs: { splits: 'array', offset: 'number', limit: 'number', totalCount: 'number' } },
      { key: 'get_split', name: 'Get Split', description: 'Get feature flag metadata by its case-sensitive name', inputs: [{ name: 'name', type: 'string', label: 'Feature flag name', required: true }, { name: 'workspace_id', type: 'string', label: 'Workspace ID (or on credential)' }], outputs: { split: 'object' } },
      { key: 'create_split', name: 'Create Split', description: 'Create a feature flag under a traffic type. Writes data — put a Human Approval step before this.', inputs: [{ name: 'name', type: 'string', label: 'Feature flag name', required: true }, { name: 'traffic_type_id', type: 'string', label: 'Traffic type ID or name', required: true }, { name: 'description', type: 'string', label: 'Description' }, { name: 'owners', type: 'array', label: 'Owners (User/Team objects)' }, { name: 'workspace_id', type: 'string', label: 'Workspace ID (or on credential)' }], outputs: { split: 'object' } },
      { key: 'update_split', name: 'Update Split Definition', description: 'Apply JSON Patch operations to a feature flag definition in one environment. Writes data — use a Human Approval step when required.', inputs: [{ name: 'name', type: 'string', label: 'Feature flag name', required: true }, { name: 'environment_id', type: 'string', label: 'Environment ID or name', required: true }, { name: 'patch', type: 'array', label: 'JSON Patch operations', required: true }, { name: 'workspace_id', type: 'string', label: 'Workspace ID (or on credential)' }], outputs: { definition: 'object' } },
      { key: 'kill_split', name: 'Submit Kill Change Request', description: 'Submit a feature flag kill request for approval in one environment. Writes data — use a Human Approval step when required.', inputs: [{ name: 'name', type: 'string', label: 'Feature flag name', required: true }, { name: 'environment_id', type: 'string', label: 'Environment ID or name', required: true }, { name: 'title', type: 'string', label: 'Change request title' }, { name: 'comment', type: 'string', label: 'Kill comment' }, { name: 'approvers', type: 'array', label: 'Approver email addresses' }, { name: 'workspace_id', type: 'string', label: 'Workspace ID (or on credential)' }], outputs: { changeRequestId: 'string', status: 'string', operationType: 'string', split: 'string', environment: 'string' } },
      { key: 'list_traffic_types', name: 'List Traffic Types', description: 'List traffic types in a Split workspace', inputs: [{ name: 'workspace_id', type: 'string', label: 'Workspace ID (or on credential)' }], outputs: { traffic_types: 'array' } },
    ], triggers: [
      { key: 'new_event', name: 'New Event', description: 'Triggered when a new Split feature flag is discovered', outputs: { id: 'string', name: 'string', description: 'string', status: 'string', trafficType: 'string' } },
    ], inputFields: [{ name: 'workspace_id', type: 'string', label: 'Workspace ID', description: 'Split workspace id from the admin console' }],
  },
  {
    key: 'linear_projects', name: 'Linear Projects', description: 'List, get, create, and update Linear projects and status updates', category: 'productivity', logoUrl: '/integrations/linear.svg', isPremium: false, authTypes: ['api_key'],
    operations: [
      { key: 'list_projects', name: 'List Projects', description: 'List Linear projects (optionally filtered by team)', inputs: [{ name: 'team_id', type: 'string', label: 'Team ID filter' }, { name: 'limit', type: 'number', label: 'Page size (max 50)' }], outputs: { projects: 'array' } },
      { key: 'get_project', name: 'Get Project', description: 'Get a single Linear project by ID', inputs: [{ name: 'project_id', type: 'string', label: 'Project ID', required: true }], outputs: { project: 'object' } },
      { key: 'create_project', name: 'Create Project', description: 'Create a Linear project under one or more teams. Writes data — put a Human Approval step before this.', inputs: [{ name: 'team_id', type: 'string', label: 'Single Team ID (compatibility)' }, { name: 'team_ids', type: 'array', label: 'Team IDs (one or more)' }, { name: 'name', type: 'string', label: 'Project name', required: true }, { name: 'description', type: 'string', label: 'Description' }, { name: 'project_status_id', type: 'string', label: 'Project status ID' }, { name: 'start_date', type: 'string', label: 'Start date (YYYY-MM-DD)' }, { name: 'target_date', type: 'string', label: 'Target date (YYYY-MM-DD)' }, { name: 'lead_id', type: 'string', label: 'Project lead ID' }, { name: 'priority', type: 'number', label: 'Priority (0 none, 1 urgent, 2 high, 3 medium, 4 low)' }], outputs: { projectCreate: 'object' } },
      { key: 'update_project', name: 'Update Project', description: 'Update a Linear project by ID. Writes data — put a Human Approval step before this.', inputs: [{ name: 'project_id', type: 'string', label: 'Project ID', required: true }, { name: 'name', type: 'string', label: 'New name' }, { name: 'description', type: 'string', label: 'Description' }, { name: 'project_status_id', type: 'string', label: 'Project status ID' }, { name: 'start_date', type: 'string', label: 'Start date (YYYY-MM-DD)' }, { name: 'target_date', type: 'string', label: 'Target date (YYYY-MM-DD)' }, { name: 'lead_id', type: 'string', label: 'Project lead ID' }, { name: 'priority', type: 'number', label: 'Priority (0–4)' }], outputs: { projectUpdate: 'object' } },
      { key: 'list_project_updates', name: 'List Project Updates', description: 'List status updates posted to a Linear project', inputs: [{ name: 'project_id', type: 'string', label: 'Project ID', required: true }, { name: 'limit', type: 'number', label: 'Page size (max 50)' }], outputs: { project: 'object' } },
      { key: 'create_project_update', name: 'Create Project Update', description: 'Post a project status update. Writes data — put a Human Approval step before this.', inputs: [{ name: 'project_id', type: 'string', label: 'Project ID', required: true }, { name: 'body', type: 'string', label: 'Update text', required: true }, { name: 'health', type: 'select', label: 'Health', options: ['onTrack', 'atRisk', 'offTrack'] }], outputs: { projectUpdateCreate: 'object' } },
    ], triggers: [
      { key: 'new_task', name: 'New Task', description: 'Triggered when a new Linear project is created', outputs: { id: 'string', name: 'string', description: 'string', state: 'string' } },
    ], inputFields: [],
  },
  {
    key: 'monday_updates', name: 'Monday.com Updates', description: 'List updates and activity logs on Monday.com boards, post updates, send notifications', category: 'productivity', logoUrl: '/integrations/monday.svg', isPremium: false, authTypes: ['api_key', 'oauth2'],
    operations: [
      { key: 'list_updates', name: 'List Updates', description: 'List recent updates across Monday.com (optionally scoped to a board)', inputs: [{ name: 'board_id', type: 'string', label: 'Board id' }, { name: 'limit', type: 'number', label: 'Limit (max 100)' }], outputs: { result: 'object' } },
      { key: 'create_update', name: 'Create Update', description: 'Post an update to a Monday.com item. Writes data — put a Human Approval step before this.', inputs: [{ name: 'item_id', type: 'string', label: 'Item ID', required: true }, { name: 'body', type: 'string', label: 'Update text', required: true }], outputs: { result: 'object' } },
      { key: 'list_activity', name: 'List Activity', description: 'List activity log entries on a Monday.com board', inputs: [{ name: 'board_id', type: 'string', label: 'Board ID', required: true }, { name: 'limit', type: 'number', label: 'Limit (max 100)' }], outputs: { result: 'object' } },
      { key: 'create_notification', name: 'Create Notification', description: 'Send a notification to a Monday.com user. Writes data — put a Human Approval step before this.', inputs: [{ name: 'user_id', type: 'string', label: 'User ID', required: true }, { name: 'target_id', type: 'string', label: 'Target ID (item/board/update)', required: true }, { name: 'text', type: 'string', label: 'Notification text', required: true }, { name: 'target_type', type: 'select', label: 'Target type', options: ['Post', 'Project'] }], outputs: { result: 'object' } },
    ], triggers: [
      { key: 'new_update', name: 'New Update', description: 'Triggered when a new update is posted in Monday.com', outputs: { id: 'string', body: 'string', createdAt: 'string', creatorId: 'string', creatorName: 'string' } },
    ], inputFields: [],
  },
  {
    key: 'freshdesk_tickets', name: 'Freshdesk Tickets', description: 'List, get, create, and update Freshdesk tickets, list conversations, add notes, and list agents', category: 'communication', logoUrl: '/integrations/freshdesk.svg', isPremium: false, authTypes: ['api_key'],
    operations: [
      { key: 'list_tickets', name: 'List Tickets', description: 'List Freshdesk tickets; status, priority, and advanced expressions use the search endpoint', inputs: [{ name: 'subdomain', type: 'string', label: 'Freshdesk subdomain (or on credential)' }, { name: 'per_page', type: 'number', label: 'Per page (max 100)' }, { name: 'page', type: 'number', label: 'Page number' }, { name: 'company_id', type: 'string', label: 'Company ID (list endpoint)' }, { name: 'requester_id', type: 'string', label: 'Requester ID (list endpoint)' }, { name: 'email', type: 'string', label: 'Requester email (list endpoint)' }, { name: 'status', type: 'number', label: 'Status code (2–5, search endpoint)' }, { name: 'priority', type: 'number', label: 'Priority (1–4, search endpoint)' }, { name: 'filter_query', type: 'string', label: 'Freshdesk search expression (max 512 chars)' }, { name: 'order_by', type: 'select', label: 'Sort field', options: ['created_at', 'due_by', 'updated_at', 'status'] }, { name: 'order_type', type: 'select', label: 'Sort order', options: ['asc', 'desc'] }, { name: 'include', type: 'array', label: 'Include: stats, requester, company, description' }], outputs: { tickets: 'array', total: 'number', page: 'number', nextPage: 'number' } },
      { key: 'get_ticket', name: 'Get Ticket', description: 'Retrieve a single Freshdesk ticket by id', inputs: [{ name: 'subdomain', type: 'string', label: 'Freshdesk subdomain (or on credential)' }, { name: 'ticket_id', type: 'number', label: 'Ticket ID', required: true }], outputs: { ticket: 'object' } },
      { key: 'create_ticket', name: 'Create Ticket', description: 'Create a Freshdesk ticket. Writes data — put a Human Approval step before this.', inputs: [{ name: 'subdomain', type: 'string', label: 'Freshdesk subdomain (or on credential)' }, { name: 'subject', type: 'string', label: 'Subject', required: true }, { name: 'description', type: 'string', label: 'Description', required: true }, { name: 'email', type: 'string', label: 'Requester email' }, { name: 'priority', type: 'number', label: 'Priority (1-4)' }, { name: 'status', type: 'number', label: 'Status (2-5)' }], outputs: { ticket: 'object' } },
      { key: 'update_ticket', name: 'Update Ticket', description: 'Update a Freshdesk ticket by id. Writes data — put a Human Approval step before this.', inputs: [{ name: 'subdomain', type: 'string', label: 'Freshdesk subdomain (or on credential)' }, { name: 'ticket_id', type: 'number', label: 'Ticket ID', required: true }, { name: 'priority', type: 'number', label: 'Priority (1-4)' }, { name: 'status', type: 'number', label: 'Status (2-5)' }], outputs: { ticket: 'object' } },
      { key: 'list_conversations', name: 'List Conversations', description: 'List conversations (replies and notes) on a Freshdesk ticket', inputs: [{ name: 'subdomain', type: 'string', label: 'Freshdesk subdomain (or on credential)' }, { name: 'ticket_id', type: 'number', label: 'Ticket ID', required: true }], outputs: { conversations: 'array' } },
      { key: 'add_note', name: 'Add Note', description: 'Add a private (or public) note to a Freshdesk ticket. Writes data — put a Human Approval step before this.', inputs: [{ name: 'subdomain', type: 'string', label: 'Freshdesk subdomain (or on credential)' }, { name: 'ticket_id', type: 'number', label: 'Ticket ID', required: true }, { name: 'body', type: 'string', label: 'Note text', required: true }, { name: 'private', type: 'boolean', label: 'Private note' }], outputs: { note: 'object' } },
      { key: 'list_agents', name: 'List Agents', description: 'List Freshdesk agents (optionally filtered by active state)', inputs: [{ name: 'subdomain', type: 'string', label: 'Freshdesk subdomain (or on credential)' }, { name: 'active', type: 'boolean', label: 'Active agents only' }], outputs: { agents: 'array' } },
    ], triggers: [
      { key: 'new_event', name: 'New Ticket', description: 'Triggered when a new ticket is created in Freshdesk', outputs: { id: 'string', subject: 'string', status: 'number', priority: 'number', createdAt: 'string', updatedAt: 'string' } },
    ], inputFields: [{ name: 'site', type: 'string', label: 'Freshdesk subdomain', description: 'Your Freshdesk subdomain, e.g. "acme" for acme.freshdesk.com' }],
  },
]

// Inline operations are implemented outside the connector registry:
// - slack.send_message / openai.chat_completion / anthropic.message run in
//   integration-manager.ts adapters;
// - http_request.request is executed natively by the workflow engine's HTTP
//   node (URL policy, safe-fetch) rather than through executeOperation.
const INLINE_OPERATIONS: Readonly<Record<string, ReadonlySet<string>>> = {
  slack: new Set(['send_message']),
  openai: new Set(['chat_completion']),
  anthropic: new Set(['message']),
  http_request: new Set(['request']),
}

function isOperationRuntimeAvailable(integrationKey: string, operationKey: string): boolean {
  return listRuntimeOperations(integrationKey).includes(operationKey)
    || INLINE_OPERATIONS[integrationKey]?.has(operationKey) === true
}

function manifestLogo(manifest: IntegrationManifest): string {
  const own = manifest.logoUrl?.match(/^\/integrations\/([^/]+)\.svg$/)?.[1]
  if (own && APP_LOGO_FILES.includes(own)) return manifest.logoUrl
  return appLogoFor(manifest.key) ?? manifest.logoUrl ?? ''
}

function withRuntimeCapabilities(manifest: IntegrationManifest): IntegrationManifest {
  const oauthProvider = getOAuthProvider(manifest.key)
  const oauthManaged = Boolean(oauthProvider)
  const oauthConfigured = Boolean(oauthProvider?.config.clientId && oauthProvider.config.clientSecret)
  const hasManualOAuthFields = ['clientId', 'clientSecret'].every(name => manifest.inputFields.some(field => field.name === name))
    && manifest.inputFields.some(field => ['refreshToken', 'accountId'].includes(field.name))
  const authTypes = manifest.authTypes.filter(type => type !== 'oauth2' || oauthManaged || hasManualOAuthFields)
  if (authTypes.length === 0) authTypes.push('bearer_token')
  return {
    ...manifest,
    // An app with no logo of its own (or one pointing at a missing file) gets the logo that matches its key, when there is one.
    logoUrl: manifestLogo(manifest),
    authTypes,
    oauthManaged,
    oauthConfigured,
    supportsManualOAuth: !oauthManaged && hasManualOAuthFields,
    liveVerified: isLiveVerified(manifest.key),
    liveVerifiedOperations: liveVerificationFor(manifest.key)?.operations ?? [],
    operations: manifest.operations.map(operation => ({
      ...operation,
      runtimeAvailable: isOperationRuntimeAvailable(manifest.key, operation.key),
    })),
  }
}


// Runtime-backed manifests for connector modules added after the original
// hand-authored catalog. These are deliberately generated from the registered
// implementation, never from a marketing-only list. Their generic JSON payload
// editor preserves each connector's native input contract until a richer,
// typed form is added for that provider.
const NO_AUTH_CONNECTORS = new Set(['webhook_sender', 'http_poller'])
/** Polling triggers for connectors whose manifest is generated rather than written out above. */
const GENERATED_POLLING_TRIGGERS: Record<string, TriggerDef[]> = {
  chargebee: [{ key: 'new_subscription', name: 'New Subscription', description: 'Checks for new subscriptions every few minutes and starts the workflow once per subscription. The site name is read from the connection\'s base URL unless you set it on the trigger', outputs: { id: 'string', status: 'string', customerId: 'string', customerEmail: 'string', customerName: 'string', planId: 'string', currency: 'string', createdAt: 'string' } }],
  wufoo: [{ key: 'new_response', name: 'New Form Entry', description: 'Checks a Wufoo form for new entries every few minutes and starts the workflow once per entry. Set the form hash on the trigger', outputs: { entryId: 'number', dateCreated: 'string', createdBy: 'string', fields: 'object' } }],
}

const BASIC_AUTH_CONNECTORS = new Set(['jenkins', 'chargebee', 'shipstation', 'woocommerce_extra', 'wordpress', 'odoo'])
const API_KEY_ONLY_CONNECTORS = new Set([
  'etsy', 'insightly', 'circle_ci', 'recurly', 'chargify', 'ontraport',
  'datadog', 'new_relic', 'pagerduty', 'statuspage', 'moosend', 'mandrill',
  'clickup_extra', 'amplitude_extra', 'pipedrive_extra', 'mailchimp_extra',
  'freshdesk_extra', 'monday_extra', 'supabase_extra', 'mixpanel_extra',
  'close_crm_extra', 'twilio_extra', 'wufoo',
])
const CONNECTOR_CATEGORIES: Record<string, IntegrationCategory> = {
  facebook_pages: 'social', facebook_messenger: 'messaging', facebook_lead_ads: 'lead_generation',
  reddit: 'social', x: 'social', linkedin: 'social', instagram: 'social', youtube: 'social', tiktok: 'social',
  pinterest: 'social', etsy: 'ecommerce', magento: 'ecommerce', marketo: 'marketing',
  pardot: 'marketing', insightly: 'crm', capsule_crm: 'crm', bitbucket: 'developer',
  circle_ci: 'developer', jenkins: 'developer', docker_hub: 'developer',
  onedrive: 'storage', threads: 'social', brex: 'accounting',
  ramp: 'accounting', hibob: 'productivity', rippling: 'productivity', crisp: 'communication',
  chargebee: 'accounting', recurly: 'accounting', chargify: 'accounting',
  gohighlevel: 'crm', keap: 'crm', ontraport: 'crm', datadog: 'analytics',
  new_relic: 'analytics', pagerduty: 'developer', statuspage: 'developer',
  twitch: 'messaging', wordpress: 'marketing', mastodon: 'social', bluesky: 'social', google_docs: 'productivity',
  google_slides: 'productivity', google_meet: 'communication', squarespace: 'ecommerce',
  workday: 'productivity', nocodb: 'database', baserow: 'database',
  moosend: 'marketing', mandrill: 'messaging', shipstation: 'ecommerce',
  shippo: 'ecommerce', printful: 'ecommerce', printify: 'ecommerce',
  taxjar: 'accounting', avalara: 'accounting', deputy: 'productivity',
  when_i_work: 'productivity', homebase: 'productivity', connecteam: 'productivity',
  clickup_extra: 'productivity', smartsheet_extra: 'productivity',
  amplitude_extra: 'analytics', crisp_extra: 'communication', pipedrive_extra: 'crm',
  quickbooks_extra: 'accounting', vercel_extra: 'developer', reddit_extra: 'messaging',
  mailchimp_extra: 'marketing', box_extra: 'storage', freshdesk_extra: 'communication',
  monday_extra: 'productivity', supabase_extra: 'database', sendgrid_extra: 'messaging',
  mixpanel_extra: 'analytics', close_crm_extra: 'crm', sentry_extra: 'developer',
  twilio_extra: 'communication', todoist_extra: 'productivity', woocommerce_extra: 'ecommerce',
  figma: 'productivity', ifttt: 'utility', vimeo: 'storage', wufoo: 'utility',
  harvest: 'productivity', calendly_extra: 'productivity', api_proxy: 'developer',
  webhook_sender: 'utility', http_poller: 'utility', splitwise: 'accounting',
  pocket: 'productivity', unsplash: 'storage',
}
const CONNECTOR_CREDENTIAL_FIELDS: Record<string, InputField[]> = {
  magento: [{ name: 'baseUrl', type: 'string', label: 'Magento store base URL', required: true, placeholder: 'https://store.example.com' }],
  marketo: [{ name: 'baseUrl', type: 'string', label: 'Marketo instance base URL', required: true }],
  insightly: [{ name: 'baseUrl', type: 'string', label: 'Insightly instance base URL', required: true }],
  capsule_crm: [{ name: 'baseUrl', type: 'string', label: 'Capsule CRM instance base URL', required: true }],
  supabase_extra: [{ name: 'baseUrl', type: 'string', label: 'Supabase project URL', required: true }],
  jenkins: [{ name: 'baseUrl', type: 'string', label: 'Jenkins base URL', required: true }],
  chargebee: [{ name: 'baseUrl', type: 'string', label: 'Chargebee site base URL', required: true }],
  chargify: [{ name: 'baseUrl', type: 'string', label: 'Chargify site base URL', required: true }],
  mastodon: [{ name: 'baseUrl', type: 'string', label: 'Mastodon instance URL', required: true }],
  wordpress: [{ name: 'baseUrl', type: 'string', label: 'WordPress site URL', required: true }],
  workday: [{ name: 'baseUrl', type: 'string', label: 'Workday tenant API base URL', required: true }],
  nocodb: [{ name: 'baseUrl', type: 'string', label: 'NocoDB instance URL', required: true }],
  baserow: [{ name: 'baseUrl', type: 'string', label: 'Baserow instance URL', required: true }],
  deputy: [{ name: 'baseUrl', type: 'string', label: 'Deputy instance URL', required: true }],
  mailchimp_extra: [{ name: 'baseUrl', type: 'string', label: 'Mailchimp data-center API base URL', required: true }],
  freshdesk_extra: [{ name: 'baseUrl', type: 'string', label: 'Freshdesk instance base URL', required: true }],
  woocommerce_extra: [{ name: 'baseUrl', type: 'string', label: 'WooCommerce store URL', required: true }],
  wufoo: [{ name: 'subdomain', type: 'string', label: 'Wufoo subdomain', required: true }],
  datadog: [{ name: 'appKey', type: 'string', label: 'Datadog application key', required: true }],
  crisp: [{ name: 'tier', type: 'select', label: 'Crisp token tier', options: ['website', 'plugin'] }],
}
function runtimeAuthTypes(key: string): string[] {
  if (NO_AUTH_CONNECTORS.has(key)) return ['none']
  if (BASIC_AUTH_CONNECTORS.has(key)) return ['basic_auth']
  if (API_KEY_ONLY_CONNECTORS.has(key)) return ['api_key']
  return ['api_key', 'bearer_token']
}

function buildRuntimeManifests(): IntegrationManifest[] {
  const byKey = new Map<string, ReturnType<typeof listRuntimeConnectors>[number]>()
  for (const connector of listRuntimeConnectors()) {
    const previous = byKey.get(connector.key)
    if (!previous) {
      byKey.set(connector.key, connector)
      continue
    }
    byKey.set(connector.key, {
      ...previous,
      operations: { ...previous.operations, ...connector.operations },
      testConnection: previous.testConnection || connector.testConnection,
    })
  }
  const generated: IntegrationManifest[] = []
  for (const connector of byKey.values()) {
    const existing = manifests.get(connector.key)
    const runtimeOperations = Object.entries(connector.operations)
    const missingOperations = runtimeOperations.filter(([key]) => !existing?.operations.some(operation => operation.key === key)).map(([key, operation]) => ({
      key,
      name: operation.name,
      description: operation.description,
      inputs: [{
        name: 'payload',
        type: 'object' as const,
        label: 'Operation input (JSON)',
        required: true,
        description: 'Enter the provider-specific fields expected by this operation as a JSON object.',
        placeholder: '{\\n  "id": "..."\\n}',
      }],
      outputs: { result: 'object' },
      runtimeInputMode: 'payload' as const,
    }))
    if (existing) {
      if (missingOperations.length > 0) manifests.set(connector.key, { ...existing, operations: [...existing.operations, ...missingOperations] })
      continue
    }
    const operations = runtimeOperations.map(([key, operation]) => ({
      key,
      name: operation.name,
      description: operation.description,
      inputs: [{
        name: 'payload',
        type: 'object' as const,
        label: 'Operation input (JSON)',
        required: true,
        description: 'Enter the provider-specific fields expected by this operation as a JSON object.',
        placeholder: '{\n  "id": "..."\n}',
      }],
      outputs: { result: 'object' },
      runtimeInputMode: 'payload' as const,
    }))
    generated.push({
      key: connector.key,
      name: connector.name,
      description: `Run ${connector.name} operations from LaylaFlow workflows`,
      category: CONNECTOR_CATEGORIES[connector.key] || 'utility',
      logoUrl: '',
      isPremium: false,
      authTypes: runtimeAuthTypes(connector.key),
      operations,
      triggers: connector.key === 'squarespace'
        ? [{ key: 'new_order', name: 'New Order', description: 'Checks for new orders every few minutes and starts the workflow once per order', outputs: { id: 'string', orderNumber: 'string', email: 'string', total: 'string', currency: 'string', items: 'array' } }]
        : ['mastodon', 'bluesky'].includes(connector.key)
        ? [{
            key: 'new_mention',
            name: 'New Mention',
            description: connector.key === 'bluesky' ? 'Triggered when the connected Bluesky account is mentioned, replied to or quoted. Requires a valid session token or handle and app password.' : 'Triggered when someone mentions the connected Mastodon account. Requires a user token with read:notifications.',
            outputs: { id: 'string', text: 'string', senderId: 'string', username: 'string', createdAt: 'string', statusId: 'string', url: 'string' },
          }]
        : (GENERATED_POLLING_TRIGGERS[connector.key] ?? []),
      inputFields: CONNECTOR_CREDENTIAL_FIELDS[connector.key] || [],
    })
  }
  return generated
}

// Initialize
for (const m of BUILTIN_MANIFESTS) {
  manifests.set(m.key, m)
}
for (const m of buildRuntimeManifests()) {
  manifests.set(m.key, m)
}

export function normalizeIntegrationOperationInput(
  operation: Pick<OperationDef, 'runtimeInputMode'>,
  submittedInput: Record<string, unknown>,
): { ok: true; input: Record<string, unknown> } | { ok: false; error: string } {
  if (operation.runtimeInputMode !== 'payload') return { ok: true, input: submittedInput }
  const payload = submittedInput.payload
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { ok: false, error: 'Operation input must be a valid JSON object' }
  }
  return { ok: true, input: payload as Record<string, unknown> }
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
