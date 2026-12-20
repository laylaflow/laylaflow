// Event trigger framework — shared contracts for polling providers.
//
// A provider turns one app's "new thing" feed (Gmail messages, Sheets rows,
// GitHub issues) into cursor-delimited events. The poller
// (src/services/event-trigger-poller.ts) owns all database state: claims,
// cursor advancement, retries, and disabling. Providers are pure transport +
// parsing: given a ConnectorContext, the trigger's config and the current
// cursor, they return the events that are new since that cursor plus the
// cursor position after them.
//
// The first poll of any trigger (cursor = null) is a BASELINE: the provider
// records where "now" is and returns zero events, so a new trigger can never
// replay old history.

import type { ConnectorContext } from '@/services/connectors/types'

export type EventTriggerIntegration =
  | 'gmail'
  | 'google_sheets'
  | 'github'
  | 'telegram'
  | 'discord'
  | 'slack'
  | 'google_calendar'
  | 'zendesk'
  | 'sentry'
  | 'monday'
  | 'mixpanel'
  | 'pipedrive'
  | 'woocommerce'
  | 'linear'
  | 'jira'
  | 'asana'
  | 'notion'
  | 'clickup'
  | 'trello'
  | 'mailchimp'
  | 'klaviyo'
  | 'convertkit'
  | 'intercom'
  | 'x'
  | 'bluesky'
  | 'mastodon'
  | 'wordpress'
  | 'instagram'
  | 'facebook_pages'
  | 'facebook_messenger'
  | 'facebook_lead_ads'
  | 'box'
  | 'todoist'
  | 'basecamp'
  | 'greenhouse'
  | 'lever'
  | 'bamboohr'
  | 'calendly'
  | 'docusign'
  | 'mailgun'
  | 'postmark'
  | 'gitlab'
  | 'vercel'
  | 'wise'
  | 'amplitude'
  | 'miro'
  | 'google_analytics_4'
  | 'plaid'
  | 'stripe_billing'
  | 'bigcommerce'
  | 'segment'
  | 'webflow'
  | 'close_crm'
  | 'outreach'
  | 'mailerlite'
  | 'customer_io'
  | 'iterable'
  | 'smartsheet'
  | 'coda'
  | 'supabase'
  | 'aircall'
  | 'ringcentral'
  | 'getresponse'
  | 'attentive'
  | 'front'
  | 'podium'
  | 'notion_databases'
  | 'hubspot_deals'
  | 'posthog'
  | 'split'
  | 'linear_projects'
  | 'monday_updates'
  | 'freshdesk_tickets'
  | 'rss'
  | 'shopify'
  | 'typeform'
  | 'airtable'
  | 'google_drive'
  | 'activecampaign'
  | 'stripe'
  | 'hubspot'
  | 'twilio'
  | 'brevo'
  | 'squarespace'
  | 'outlook'
  | 'zoho_crm'
  | 'salesforce'
  | 'quickbooks'
  | 'xero'
  | 'zoom'
  | 'paystack'
  | 'flutterwave'
  | 'dropbox'
  | 'google_forms'
  | 'square'
  | 'razorpay'
  | 'chargebee'
  | 'wufoo'
  | 'eventbrite'

export type EventTriggerEvent =
  | 'new_email'
  | 'new_row'
  | 'new_issue'
  | 'new_message'
  | 'new_unresolved_issue'
  | 'new_item'
  | 'new_event'
  | 'new_deal'
  | 'new_order'
  | 'new_task'
  | 'new_page'
  | 'new_card'
  | 'new_subscriber'
  | 'new_profile'
  | 'new_conversation'
  | 'new_comment'
  | 'new_mention'
  | 'new_ticket'
  | 'new_file'
  | 'new_todo'
  | 'new_candidate'
  | 'new_employee'
  | 'new_invitee'
  | 'new_envelope'
  | 'new_merge_request'
  | 'new_deployment'
  | 'new_transfer'
  | 'new_report_row'
  | 'new_transaction'
  | 'new_attendee'
  | 'new_bounce'
  | 'new_subscription'
  | 'new_destination'
  | 'new_collection_item'
  | 'new_lead'
  | 'new_prospect'
  | 'new_list'
  | 'new_call'
  | 'new_page'
  | 'new_deal'
  | 'new_update'
  | 'new_response'
  | 'new_record'
  | 'new_contact'
  | 'new_invoice'
  | 'new_or_updated_invoice'
  | 'new_recording'
  | 'new_or_updated_file'

/** One new provider event. `cursor` is the trigger's resume position AFTER this event, used for one-at-a-time advancement. */
export interface EventTriggerPollEvent {
  id: string
  payload: Record<string, unknown>
  cursor: unknown
}

export interface EventTriggerPollResult {
  events: EventTriggerPollEvent[]
  /** Resume position after every returned event (null events case included). */
  nextCursor: unknown
  /** Non-fatal provider observation worth a worker log line (e.g. a shrinking sheet). Never contains secrets. */
  notice?: string
}

/**
 * Why a poll failed. Drives the poller's fail-closed rules:
 * auth → disable immediately; rate_limited/server → exponential backoff;
 * permanent → counts toward the consecutive-failure auto-disable like everything else.
 */
export type EventTriggerPollErrorKind = 'auth' | 'rate_limited' | 'server' | 'permanent'

export class EventTriggerPollError extends Error {
  constructor(
    public readonly kind: EventTriggerPollErrorKind,
    message: string,
    public readonly status?: number,
  ) {
    super(message)
    this.name = 'EventTriggerPollError'
  }
}

export interface EventTriggerProvider {
  /** Poll the provider for events newer than `cursor`. `cursor === null` means baseline. */
  poll(ctx: ConnectorContext, config: Record<string, unknown>, cursor: unknown): Promise<EventTriggerPollResult>
}

export type EventTriggerProviderMap = Partial<Record<EventTriggerIntegration, EventTriggerProvider>>

/** Integration id the credentials table carries for each provider (CredentialSelect filters on the same ids). */
export const EVENT_TRIGGER_INTEGRATIONS: EventTriggerIntegration[] = [
  'gmail',
  'google_sheets',
  'github',
  'telegram',
  'discord',
  'slack',
  'google_calendar',
  'zendesk',
  'sentry',
  'monday',
  'mixpanel',
  'pipedrive',
  'woocommerce',
  'linear',
  'jira',
  'asana',
  'notion',
  'clickup',
  'trello',
  'mailchimp',
  'klaviyo',
  'convertkit',
  'intercom',
  'x',
  'bluesky',
  'mastodon',
  'wordpress',
  'instagram',
  'facebook_pages',
  'facebook_messenger',
  'facebook_lead_ads',
  'box',
  'todoist',
  'basecamp',
  'greenhouse',
  'lever',
  'bamboohr',
  'calendly',
  'docusign',
  'mailgun',
  'postmark',
  'gitlab',
  'vercel',
  'wise',
  'amplitude',
  'miro',
  'google_analytics_4',
  'plaid',
  'stripe_billing',
  'bigcommerce',
  'segment',
  'webflow',
  'close_crm',
  'outreach',
  'mailerlite',
  'customer_io',
  'iterable',
  'smartsheet',
  'coda',
  'supabase',
  'aircall',
  'ringcentral',
  'getresponse',
  'attentive',
  'front',
  'podium',
  'notion_databases',
  'hubspot_deals',
  'posthog',
  'split',
  'linear_projects',
  'monday_updates',
  'freshdesk_tickets',
  'rss',
  'shopify',
  'typeform',
  'airtable',
  'google_drive',
  'activecampaign',
  'stripe',
  'hubspot',
  'twilio',
  'brevo',
  'squarespace',
  'outlook',
  'zoho_crm',
  'salesforce',
  'quickbooks',
  'xero',
  'zoom',
  'paystack',
  'flutterwave',
  'dropbox',
  'google_forms',
  'square',
  'razorpay',
  'chargebee',
  'wufoo',
  'eventbrite',
]

const EVENT_TRIGGER_INTEGRATION_SET = new Set<EventTriggerIntegration>(EVENT_TRIGGER_INTEGRATIONS)

export function isEventTriggerIntegration(value: unknown): value is EventTriggerIntegration {
  return typeof value === 'string' && EVENT_TRIGGER_INTEGRATION_SET.has(value as EventTriggerIntegration)
}

const EVENT_TRIGGER_EVENT_SET = new Set<EventTriggerEvent>([
  'new_email', 'new_row', 'new_issue', 'new_message', 'new_unresolved_issue',
  'new_item', 'new_event', 'new_deal', 'new_order', 'new_task', 'new_page',
  'new_attendee', 'new_card', 'new_subscriber', 'new_profile', 'new_conversation', 'new_comment', 'new_mention', 'new_ticket', 'new_file',
  'new_todo', 'new_candidate', 'new_employee', 'new_invitee',
  'new_envelope', 'new_merge_request', 'new_deployment', 'new_transfer',
  'new_report_row', 'new_transaction', 'new_bounce',
  'new_subscription', 'new_destination', 'new_collection_item',
  'new_lead', 'new_prospect', 'new_list', 'new_call',
  'new_page', 'new_deal', 'new_update', 'new_response', 'new_record', 'new_contact', 'new_invoice', 'new_or_updated_invoice', 'new_recording', 'new_or_updated_file',
])

export function isEventTriggerEvent(value: unknown): value is EventTriggerEvent {
  return typeof value === 'string' && EVENT_TRIGGER_EVENT_SET.has(value as EventTriggerEvent)
}

/** The one event each integration can emit. */
export const INTEGRATION_EVENTS: Record<EventTriggerIntegration, EventTriggerEvent> = {
  gmail: 'new_email',
  google_sheets: 'new_row',
  github: 'new_issue',
  telegram: 'new_message',
  discord: 'new_message',
  slack: 'new_message',
  google_calendar: 'new_event',
  zendesk: 'new_ticket',
  sentry: 'new_unresolved_issue',
  monday: 'new_item',
  mixpanel: 'new_event',
  pipedrive: 'new_deal',
  woocommerce: 'new_order',
  linear: 'new_issue',
  jira: 'new_issue',
  asana: 'new_task',
  notion: 'new_page',
  clickup: 'new_task',
  trello: 'new_card',
  mailchimp: 'new_subscriber',
  klaviyo: 'new_profile',
  convertkit: 'new_subscriber',
  intercom: 'new_conversation',
  x: 'new_mention',
  bluesky: 'new_mention',
  mastodon: 'new_mention',
  wordpress: 'new_comment',
  instagram: 'new_comment',
  facebook_pages: 'new_item',
  facebook_messenger: 'new_message',
  facebook_lead_ads: 'new_lead',
  box: 'new_file',
  todoist: 'new_task',
  basecamp: 'new_todo',
  greenhouse: 'new_candidate',
  lever: 'new_candidate',
  bamboohr: 'new_employee',
  calendly: 'new_invitee',
  docusign: 'new_envelope',
  mailgun: 'new_event',
  postmark: 'new_bounce',
  gitlab: 'new_merge_request',
  vercel: 'new_deployment',
  wise: 'new_transfer',
  amplitude: 'new_event',
  miro: 'new_page',
  google_analytics_4: 'new_report_row',
  plaid: 'new_transaction',
  stripe_billing: 'new_subscription',
  bigcommerce: 'new_order',
  segment: 'new_destination',
  webflow: 'new_collection_item',
  close_crm: 'new_lead',
  outreach: 'new_prospect',
  mailerlite: 'new_subscriber',
  customer_io: 'new_event',
  iterable: 'new_list',
  smartsheet: 'new_row',
  coda: 'new_row',
  supabase: 'new_row',
  aircall: 'new_call',
  ringcentral: 'new_call',
  getresponse: 'new_subscriber',
  attentive: 'new_subscriber',
  front: 'new_conversation',
  podium: 'new_message',
  notion_databases: 'new_page',
  hubspot_deals: 'new_deal',
  posthog: 'new_event',
  split: 'new_event',
  linear_projects: 'new_task',
  monday_updates: 'new_update',
  freshdesk_tickets: 'new_event',
  rss: 'new_item',
  shopify: 'new_order',
  typeform: 'new_response',
  airtable: 'new_record',
  google_drive: 'new_file',
  activecampaign: 'new_contact',
  stripe: 'new_transaction',
  hubspot: 'new_contact',
  twilio: 'new_message',
  brevo: 'new_contact',
  squarespace: 'new_order',
  outlook: 'new_email',
  zoho_crm: 'new_lead',
  salesforce: 'new_lead',
  quickbooks: 'new_invoice',
  xero: 'new_or_updated_invoice',
  zoom: 'new_recording',
  paystack: 'new_transaction',
  flutterwave: 'new_transaction',
  dropbox: 'new_or_updated_file',
  google_forms: 'new_response',
  square: 'new_transaction',
  razorpay: 'new_transaction',
  chargebee: 'new_subscription',
  wufoo: 'new_response',
  eventbrite: 'new_attendee',
}

/** Triggers that read a public source and need no connection (no credential, no token). */
export const CREDENTIALLESS_EVENT_TRIGGER_INTEGRATIONS: EventTriggerIntegration[] = ['rss']
export const isCredentiallessEventTrigger = (integration: unknown): boolean =>
  typeof integration === 'string' && (CREDENTIALLESS_EVENT_TRIGGER_INTEGRATIONS as string[]).includes(integration)
