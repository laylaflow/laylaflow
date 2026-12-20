// Provider registry and node-config validation for event triggers.
//
// The poller uses PROVIDERS by default; tests inject their own map so no
// test ever touches the network. Config validation is a pure function shared
// by the sync service (warnings at save time) and the poller (fail-closed
// at poll time).

import type { EventTriggerIntegration, EventTriggerProviderMap } from './types'
import { INTEGRATION_EVENTS } from './types'
import { rssEventTriggerProvider, validateRssConfig } from './providers/rss'
import { gmailEventTriggerProvider } from './providers/gmail'
import { googleSheetsEventTriggerProvider } from './providers/google-sheets'
import { githubEventTriggerProvider } from './providers/github'
import { SHEETS_RANGE_DEFAULT } from './providers/google-sheets'
import { telegramEventTriggerProvider } from './providers/telegram'
import { discordEventTriggerProvider } from './providers/discord'
import { slackEventTriggerProvider, isSlackChannelId } from './providers/slack'
import { googleCalendarEventTriggerProvider } from './providers/google-calendar'
import { zendeskEventTriggerProvider, isZendeskSubdomain } from './providers/zendesk'
import { isCalendarId } from '@/services/google-calendar-event'
import { sentryEventTriggerProvider } from './providers/sentry'
import { mondayEventTriggerProvider } from './providers/monday'
import { mixpanelEventTriggerProvider } from './providers/mixpanel'
import { pipedriveEventTriggerProvider } from './providers/pipedrive'
import { woocommerceEventTriggerProvider } from './providers/woocommerce'
import { linearEventTriggerProvider } from './providers/linear'
import { jiraEventTriggerProvider } from './providers/jira'
import { asanaEventTriggerProvider } from './providers/asana'
import { notionEventTriggerProvider } from './providers/notion'
import { clickupEventTriggerProvider } from './providers/clickup'
import { trelloEventTriggerProvider } from './providers/trello'
import { mailchimpEventTriggerProvider } from './providers/mailchimp'
import { klaviyoEventTriggerProvider } from './providers/klaviyo'
import { convertkitEventTriggerProvider } from './providers/convertkit'
import { intercomEventTriggerProvider } from './providers/intercom'
import { xMentionsEventTriggerProvider } from './providers/x'
import { blueskyMentionsEventTriggerProvider } from './providers/bluesky'
import { mastodonMentionsEventTriggerProvider } from './providers/mastodon'
import { wordpressEventTriggerProvider } from './providers/wordpress'
import { instagramEventTriggerProvider } from './providers/instagram'
import { facebookMessengerEventTriggerProvider } from './providers/facebook-messenger'
import { facebookPagesEventTriggerProvider, FACEBOOK_WATCH_KINDS } from './providers/facebook-pages'
import { facebookLeadAdsEventTriggerProvider } from './providers/facebook-lead-ads'
import { boxEventTriggerProvider } from './providers/box'
import { todoistEventTriggerProvider } from './providers/todoist'
import { basecampEventTriggerProvider } from './providers/basecamp'
import { greenhouseEventTriggerProvider } from './providers/greenhouse'
import { leverEventTriggerProvider } from './providers/lever'
import { bambooHrEventTriggerProvider } from './providers/bamboohr'
import { calendlyEventTriggerProvider } from './providers/calendly'
import { docusignEventTriggerProvider } from './providers/docusign'
import { mailgunEventTriggerProvider } from './providers/mailgun'
import { postmarkEventTriggerProvider } from './providers/postmark'
import { gitlabEventTriggerProvider } from './providers/gitlab'
import { vercelEventTriggerProvider } from './providers/vercel'
import { wiseEventTriggerProvider } from './providers/wise'
import { amplitudeEventTriggerProvider } from './providers/amplitude'
import { miroEventTriggerProvider } from './providers/miro'
import { ga4EventTriggerProvider } from './providers/google-analytics-4'
import { plaidEventTriggerProvider } from './providers/plaid'
import { stripeBillingEventTriggerProvider } from './providers/stripe-billing'
import { bigcommerceEventTriggerProvider } from './providers/bigcommerce'
import { segmentEventTriggerProvider } from './providers/segment'
import { webflowEventTriggerProvider } from './providers/webflow'
import { closeCrmEventTriggerProvider } from './providers/close-crm'
import { outreachEventTriggerProvider } from './providers/outreach'
import { mailerliteEventTriggerProvider } from './providers/mailerlite'
import { customerIoEventTriggerProvider } from './providers/customer-io'
import { iterableEventTriggerProvider } from './providers/iterable'
import { smartsheetEventTriggerProvider } from './providers/smartsheet'
import { codaEventTriggerProvider } from './providers/coda'
import { supabaseEventTriggerProvider } from './providers/supabase'
import { aircallEventTriggerProvider } from './providers/aircall'
import { ringcentralEventTriggerProvider } from './providers/ringcentral'
import { getResponseEventTriggerProvider } from './providers/getresponse'
import { attentiveEventTriggerProvider } from './providers/attentive'
import { frontEventTriggerProvider } from './providers/front'
import { podiumEventTriggerProvider } from './providers/podium'
import { notionDatabasesEventTriggerProvider } from './providers/notion-databases'
import { hubspotDealsEventTriggerProvider } from './providers/hubspot-deals'
import { posthogEventTriggerProvider } from './providers/posthog'
import { splitEventTriggerProvider } from './providers/split'
import { linearProjectsEventTriggerProvider } from './providers/linear-projects'
import { mondayUpdatesEventTriggerProvider } from './providers/monday-updates'
import { freshdeskTicketsEventTriggerProvider } from './providers/freshdesk-tickets'
import { shopifyEventTriggerProvider } from './providers/shopify'
import { typeformEventTriggerProvider } from './providers/typeform'
import { airtableEventTriggerProvider } from './providers/airtable'
import { googleDriveEventTriggerProvider } from './providers/google-drive'
import { activeCampaignEventTriggerProvider } from './providers/activecampaign'
import { stripeEventTriggerProvider } from './providers/stripe'
import { hubspotEventTriggerProvider } from './providers/hubspot'
import { twilioEventTriggerProvider } from './providers/twilio'
import { brevoEventTriggerProvider } from './providers/brevo'
import { squarespaceEventTriggerProvider } from './providers/squarespace'
import { outlookEventTriggerProvider } from './providers/outlook'
import { zohoCrmEventTriggerProvider } from './providers/zoho-crm'
import { salesforceEventTriggerProvider } from './providers/salesforce'
import { quickbooksEventTriggerProvider } from './providers/quickbooks'
import { xeroEventTriggerProvider } from './providers/xero'
import { zoomEventTriggerProvider } from './providers/zoom'
import { paystackEventTriggerProvider } from './providers/paystack'
import { flutterwaveEventTriggerProvider } from './providers/flutterwave'
import { dropboxEventTriggerProvider } from './providers/dropbox'
import { googleFormsEventTriggerProvider, GOOGLE_FORM_ID_PATTERN } from './providers/google-forms'
import { squareEventTriggerProvider } from './providers/square'
import { razorpayEventTriggerProvider } from './providers/razorpay'
import { chargebeeEventTriggerProvider, CHARGEBEE_SITE_PATTERN } from './providers/chargebee'
import { wufooEventTriggerProvider, WUFOO_FORM_PATTERN, WUFOO_SUBDOMAIN_PATTERN } from './providers/wufoo'
import { eventbriteEventTriggerProvider, EVENTBRITE_EVENT_ID_PATTERN } from './providers/eventbrite'
import { validateTypeformConfig } from './providers/typeform'
import { validateAirtableConfig } from './providers/airtable'
import { validateDriveConfig } from './providers/google-drive'

export const EVENT_TRIGGER_PROVIDERS: EventTriggerProviderMap = {
  gmail: gmailEventTriggerProvider,
  google_sheets: googleSheetsEventTriggerProvider,
  github: githubEventTriggerProvider,
  telegram: telegramEventTriggerProvider,
  discord: discordEventTriggerProvider,
  slack: slackEventTriggerProvider,
  google_calendar: googleCalendarEventTriggerProvider,
  zendesk: zendeskEventTriggerProvider,
  sentry: sentryEventTriggerProvider,
  monday: mondayEventTriggerProvider,
  mixpanel: mixpanelEventTriggerProvider,
  pipedrive: pipedriveEventTriggerProvider,
  woocommerce: woocommerceEventTriggerProvider,
  linear: linearEventTriggerProvider,
  jira: jiraEventTriggerProvider,
  asana: asanaEventTriggerProvider,
  notion: notionEventTriggerProvider,
  clickup: clickupEventTriggerProvider,
  trello: trelloEventTriggerProvider,
  mailchimp: mailchimpEventTriggerProvider,
  klaviyo: klaviyoEventTriggerProvider,
  convertkit: convertkitEventTriggerProvider,
  intercom: intercomEventTriggerProvider,
  x: xMentionsEventTriggerProvider,
  bluesky: blueskyMentionsEventTriggerProvider,
  mastodon: mastodonMentionsEventTriggerProvider,
  wordpress: wordpressEventTriggerProvider,
  instagram: instagramEventTriggerProvider,
  facebook_pages: facebookPagesEventTriggerProvider,
  facebook_messenger: facebookMessengerEventTriggerProvider,
  facebook_lead_ads: facebookLeadAdsEventTriggerProvider,
  box: boxEventTriggerProvider,
  todoist: todoistEventTriggerProvider,
  basecamp: basecampEventTriggerProvider,
  greenhouse: greenhouseEventTriggerProvider,
  lever: leverEventTriggerProvider,
  bamboohr: bambooHrEventTriggerProvider,
  calendly: calendlyEventTriggerProvider,
  docusign: docusignEventTriggerProvider,
  mailgun: mailgunEventTriggerProvider,
  postmark: postmarkEventTriggerProvider,
  gitlab: gitlabEventTriggerProvider,
  vercel: vercelEventTriggerProvider,
  wise: wiseEventTriggerProvider,
  amplitude: amplitudeEventTriggerProvider,
  miro: miroEventTriggerProvider,
  google_analytics_4: ga4EventTriggerProvider,
  plaid: plaidEventTriggerProvider,
  stripe_billing: stripeBillingEventTriggerProvider,
  bigcommerce: bigcommerceEventTriggerProvider,
  segment: segmentEventTriggerProvider,
  webflow: webflowEventTriggerProvider,
  close_crm: closeCrmEventTriggerProvider,
  outreach: outreachEventTriggerProvider,
  mailerlite: mailerliteEventTriggerProvider,
  customer_io: customerIoEventTriggerProvider,
  iterable: iterableEventTriggerProvider,
  smartsheet: smartsheetEventTriggerProvider,
  coda: codaEventTriggerProvider,
  supabase: supabaseEventTriggerProvider,
  aircall: aircallEventTriggerProvider,
  ringcentral: ringcentralEventTriggerProvider,
  getresponse: getResponseEventTriggerProvider,
  attentive: attentiveEventTriggerProvider,
  front: frontEventTriggerProvider,
  podium: podiumEventTriggerProvider,
  notion_databases: notionDatabasesEventTriggerProvider,
  hubspot_deals: hubspotDealsEventTriggerProvider,
  posthog: posthogEventTriggerProvider,
  split: splitEventTriggerProvider,
  linear_projects: linearProjectsEventTriggerProvider,
  monday_updates: mondayUpdatesEventTriggerProvider,
  freshdesk_tickets: freshdeskTicketsEventTriggerProvider,
  shopify: shopifyEventTriggerProvider,
  typeform: typeformEventTriggerProvider,
  airtable: airtableEventTriggerProvider,
  google_drive: googleDriveEventTriggerProvider,
  activecampaign: activeCampaignEventTriggerProvider,
  stripe: stripeEventTriggerProvider,
  hubspot: hubspotEventTriggerProvider,
  twilio: twilioEventTriggerProvider,
  brevo: brevoEventTriggerProvider,
  squarespace: squarespaceEventTriggerProvider,
  outlook: outlookEventTriggerProvider,
  zoho_crm: zohoCrmEventTriggerProvider,
  salesforce: salesforceEventTriggerProvider,
  quickbooks: quickbooksEventTriggerProvider,
  xero: xeroEventTriggerProvider,
  zoom: zoomEventTriggerProvider,
  paystack: paystackEventTriggerProvider,
  flutterwave: flutterwaveEventTriggerProvider,
  dropbox: dropboxEventTriggerProvider,
  google_forms: googleFormsEventTriggerProvider,
  square: squareEventTriggerProvider,
  razorpay: razorpayEventTriggerProvider,
  chargebee: chargebeeEventTriggerProvider,
  wufoo: wufooEventTriggerProvider,
  eventbrite: eventbriteEventTriggerProvider,
}

/** Providers that need no connection. Kept apart from EVENT_TRIGGER_PROVIDERS, which is the credentialed set. */
export const CREDENTIALLESS_EVENT_TRIGGER_PROVIDERS: EventTriggerProviderMap = {
  rss: rssEventTriggerProvider,
}

const MAX_CONFIG_STRING = 500
const GITHUB_REPO_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}\/[A-Za-z0-9._-]{1,100}$/
const SHEETS_ID_PATTERN = /^[A-Za-z0-9_-]{10,}$/
const SNOWFLAKE_PATTERN = /^\d{17,20}$/
const ASANA_GID_PATTERN = /^\d{15,32}$/

/**
 * Provider-specific config warnings. Empty list = usable config. Never throws:
 * the sync turns these into workflow-validation warnings (is_valid untouched)
 * and the poller treats a non-empty list as a permanent poll failure so a
 * broken config can never silently loop.
 */
export function validateEventTriggerConfig(integration: EventTriggerIntegration, config: unknown): string[] {
  const warnings: string[] = []
  const data = config && typeof config === 'object' && !Array.isArray(config)
    ? (config as Record<string, unknown>)
    : {}

  const badString = (value: unknown) => typeof value === 'string' && value.trim().length > MAX_CONFIG_STRING

  if (integration === 'rss') return validateRssConfig(data)

  if (integration === 'gmail') {
    const query = data.query
    if (query !== undefined && typeof query !== 'string') warnings.push('Gmail query must be text.')
    else if (badString(query)) warnings.push('Gmail query is too long (500 characters maximum).')
    const label = data.label
    if (label !== undefined && typeof label !== 'string') warnings.push('Gmail label must be text.')
    else if (badString(label)) warnings.push('Gmail label is too long (500 characters maximum).')
    return warnings
  }

  if (integration === 'google_sheets') {
    const spreadsheetId = data.spreadsheetId
    if (typeof spreadsheetId !== 'string' || !SHEETS_ID_PATTERN.test(spreadsheetId.trim())) {
      warnings.push('Google Sheets trigger needs a valid spreadsheetId (open the node and pick a spreadsheet).')
    }
    const range = data.range
    if (range !== undefined && typeof range !== 'string') warnings.push('Google Sheets range must be text.')
    else if (badString(range)) warnings.push('Google Sheets range is too long (500 characters maximum).')
    else if (typeof range === 'string' && range.trim() && /["']/.test(range)) warnings.push('Google Sheets range must not contain quotes.')
    const headerRow = data.headerRow
    if (headerRow !== undefined && typeof headerRow !== 'boolean') warnings.push('headerRow must be true or false.')
    return warnings
  }

  if (integration === 'github') {
    const repo = data.repo
    if (typeof repo !== 'string' || !GITHUB_REPO_PATTERN.test(repo.trim())) {
      warnings.push('GitHub trigger needs a repo as "owner/name".')
    }
    const labels = data.labels
    if (labels !== undefined && typeof labels !== 'string') warnings.push('GitHub labels must be text.')
    else if (badString(labels)) warnings.push('GitHub labels are too long (500 characters maximum).')
    return warnings
  }

  if (integration === 'telegram') {
    const chatIds = data.chatIds
    if (chatIds !== undefined && typeof chatIds !== 'string') warnings.push('Telegram chatIds filter must be text (comma-separated).')
    else if (badString(chatIds)) warnings.push('Telegram chatIds filter is too long (500 characters maximum).')
    return warnings
  }

  if (integration === 'google_forms') {
    const formId = data.formId
    if (typeof formId !== 'string' || !GOOGLE_FORM_ID_PATTERN.test(formId.trim())) warnings.push('Google Forms trigger needs a valid formId (the long id in the form\'s edit URL).')
    return warnings
  }

  if (integration === 'dropbox') {
    const path = data.path
    if (path !== undefined && typeof path !== 'string') warnings.push('Dropbox folder path must be text, for example "/Clients/Invoices" (leave empty for the whole Dropbox).')
    else if (badString(path)) warnings.push('Dropbox folder path is too long (500 characters maximum).')
    return warnings
  }

  if (integration === 'chargebee') {
    if (data.site !== undefined && data.site !== '' && (typeof data.site !== 'string' || !CHARGEBEE_SITE_PATTERN.test(data.site.trim()))) warnings.push('Chargebee site must be your site name, for example "acme" for acme.chargebee.com (leave empty to use the connection\'s base URL).')
    return warnings
  }

  if (integration === 'wufoo') {
    if (typeof data.formHash !== 'string' || !WUFOO_FORM_PATTERN.test(data.formHash.trim())) warnings.push('Wufoo trigger needs a formHash (the form identifier from its API information page).')
    if (data.subdomain !== undefined && data.subdomain !== '' && (typeof data.subdomain !== 'string' || !WUFOO_SUBDOMAIN_PATTERN.test(data.subdomain.trim()))) warnings.push('Wufoo subdomain must be your account name, for example "acme" for acme.wufoo.com.')
    return warnings
  }

  if (integration === 'eventbrite') {
    if (typeof data.eventId !== 'string' || !EVENTBRITE_EVENT_ID_PATTERN.test(data.eventId.trim())) warnings.push('Eventbrite trigger needs an eventId (the number in the event\'s URL).')
    return warnings
  }

  if (integration === 'discord') {
    const channelId = data.channelId
    if (typeof channelId !== 'string' || !SNOWFLAKE_PATTERN.test(channelId.trim())) {
      warnings.push('Discord trigger needs a valid channelId (17-20 digit snowflake).')
    }
    return warnings
  }

  if (integration === 'slack') {
    if (!isSlackChannelId(data.channelId)) warnings.push('Slack trigger needs a channel ID such as C0123456789 (invite the bot to the channel first).')
    if (data.includeBots !== undefined && typeof data.includeBots !== 'boolean') warnings.push('Slack includeBots must be true or false.')
    return warnings
  }

  if (integration === 'zendesk') {
    if (!isZendeskSubdomain(data.subdomain)) warnings.push('Zendesk trigger needs your subdomain, for example "acme" for acme.zendesk.com.')
    return warnings
  }

  if (integration === 'google_calendar') {
    if (data.calendarId !== undefined && data.calendarId !== '' && !isCalendarId(data.calendarId)) warnings.push('Google Calendar calendarId must be "primary" or a calendar ID such as name@group.calendar.google.com.')
    if (data.includeCancelled !== undefined && typeof data.includeCancelled !== 'boolean') warnings.push('Google Calendar includeCancelled must be true or false.')
    return warnings
  }

  if (integration === 'sentry') {
    const org = data.organizationSlug
    if (typeof org !== 'string' || !org.trim()) {
      warnings.push('Sentry trigger needs an organizationSlug.')
    }
    const project = data.project
    if (project !== undefined && typeof project !== 'string') warnings.push('Sentry project filter must be text.')
    else if (badString(project)) warnings.push('Sentry project filter is too long (500 characters maximum).')
    return warnings
  }

  if (integration === 'monday') {
    const boardId = data.boardId
    if (boardId === undefined || boardId === null || boardId === '' || (typeof boardId !== 'number' && typeof boardId !== 'string')) {
      warnings.push('Monday.com trigger needs a numeric boardId.')
    } else if (typeof boardId === 'string' && !/^\d{1,20}$/.test(boardId.trim())) {
      warnings.push('Monday.com boardId must be numeric.')
    }
    return warnings
  }

  if (integration === 'mixpanel') {
    const events = data.events
    if (events !== undefined && typeof events !== 'string') warnings.push('Mixpanel events filter must be a comma-separated string.')
    else if (badString(events)) warnings.push('Mixpanel events filter is too long (500 characters maximum).')
    const distinctId = data.distinctId
    if (distinctId !== undefined && typeof distinctId !== 'string') warnings.push('Mixpanel distinctId must be text.')
    else if (badString(distinctId)) warnings.push('Mixpanel distinctId is too long (500 characters maximum).')
    return warnings
  }

  if (integration === 'pipedrive') {
    // Pipedrive trigger polls all deals in the credential's pipeline; no extra config required.
    return warnings
  }

  if (integration === 'woocommerce') {
    // WooCommerce reads the shop URL from the credential's `shop` field; no extra config required.
    return warnings
  }

  if (integration === 'linear') {
    // Linear polls all issues the credential can see; no extra config required.
    return warnings
  }

  if (integration === 'jira') {
    const cloudId = data.cloudId
    if (typeof cloudId !== 'string' || !cloudId.trim()) {
      warnings.push('Jira trigger needs a cloudId (your Atlassian cloud id).')
    }
    const jql = data.jql
    if (jql !== undefined && typeof jql !== 'string') warnings.push('Jira JQL filter must be text.')
    else if (badString(jql)) warnings.push('Jira JQL is too long (500 characters maximum).')
    return warnings
  }

  if (integration === 'asana') {
    const projectGid = data.projectGid
    if (typeof projectGid !== 'string' || !ASANA_GID_PATTERN.test(projectGid.trim())) {
      warnings.push('Asana trigger needs a valid projectGid (16-32 digit numeric string).')
    }
    return warnings
  }

  if (integration === 'notion') {
    const databaseId = data.databaseId
    if (databaseId !== undefined && typeof databaseId !== 'string') warnings.push('Notion databaseId filter must be text.')
    else if (badString(databaseId)) warnings.push('Notion databaseId filter is too long (500 characters maximum).')
    return warnings
  }

  if (integration === 'clickup') {
    const listId = data.listId
    if (typeof listId !== 'string' || !/^\d{1,30}$/.test(listId.trim())) {
      warnings.push('ClickUp trigger needs a numeric listId.')
    }
    return warnings
  }

  if (integration === 'trello') {
    const listId = data.listId
    if (typeof listId !== 'string' || !listId.trim()) {
      warnings.push('Trello trigger needs a listId.')
    }
    return warnings
  }

  if (integration === 'mailchimp') {
    const listId = data.listId
    if (typeof listId !== 'string' || !listId.trim()) {
      warnings.push('Mailchimp trigger needs a listId.')
    }
    return warnings
  }

  if (integration === 'klaviyo') {
    // Klaviyo polls all profiles the credential can see; no extra config required.
    return warnings
  }

  if (integration === 'convertkit') {
    // ConvertKit polls all subscribers the credential can see; no extra config required.
    return warnings
  }

  if (integration === 'instagram') {
    // Instagram watches the Business Account's 10 most recent posts; no extra config required.
    return warnings
  }

  if (integration === 'facebook_messenger') {
    // Messenger watches the Page's 10 most recently active conversations; no extra config required.
    return warnings
  }

  if (integration === 'facebook_pages') {
    const watch = data.watch
    if (watch !== undefined && !(FACEBOOK_WATCH_KINDS as readonly string[]).includes(String(watch))) warnings.push('Facebook Pages trigger must watch posts, videos, photos or comments.')
    return warnings
  }

  if (integration === 'facebook_lead_ads') {
    const formId = data.formId
    if (typeof formId !== 'string' || !/^\d{5,30}$/.test(formId.trim())) {
      warnings.push('Facebook Lead Ads trigger needs a numeric lead form ID.')
    }
    return warnings
  }

  if (integration === 'intercom') {
    // Intercom polls all conversations the credential can see; no extra config required.
    return warnings
  }

  if (integration === 'x') {
    // X polls the authenticated account's mentions timeline; requires tweet.read and users.read.
    return warnings
  }

  if (integration === 'wordpress') {
    // WordPress polls approved comments on the connected site; ignoreOwnComments defaults to on.
    if (data.ignoreOwnComments !== undefined && typeof data.ignoreOwnComments !== 'boolean') warnings.push('WordPress ignoreOwnComments must be true or false.')
    return warnings
  }

  if (integration === 'mastodon') {
    // Mastodon polls the authenticated instance inbox; the credential needs read:notifications.
    return warnings
  }

  if (integration === 'box') {
    const folderId = data.folderId
    if (folderId !== undefined && typeof folderId !== 'string') warnings.push('Box folderId must be text.')
    else if (badString(folderId)) warnings.push('Box folderId is too long (500 characters maximum).')
    return warnings
  }

  if (integration === 'todoist') {
    const projectId = data.projectId
    if (projectId !== undefined && typeof projectId !== 'string') warnings.push('Todoist projectId filter must be text.')
    else if (badString(projectId)) warnings.push('Todoist projectId filter is too long (500 characters maximum).')
    return warnings
  }

  if (integration === 'basecamp') {
    const accountId = data.accountId
    if (typeof accountId !== 'string' || !accountId.trim()) warnings.push('Basecamp trigger needs an accountId.')
    const projectId = data.projectId
    if (typeof projectId !== 'string' || !projectId.trim()) warnings.push('Basecamp trigger needs a projectId.')
    const todolistId = data.todolistId
    if (typeof todolistId !== 'string' || !todolistId.trim()) warnings.push('Basecamp trigger needs a todolistId.')
    return warnings
  }

  if (integration === 'greenhouse') {
    // Greenhouse polls all candidates the credential can see; no extra config required.
    return warnings
  }

  if (integration === 'lever') {
    // Lever polls all candidates the credential can see; no extra config required.
    return warnings
  }

  if (integration === 'bamboohr') {
    // BambooHR reads the subdomain from the credential's `site` field; no extra config required.
    return warnings
  }

  if (integration === 'calendly') {
    // Calendly polls all invitees for the authenticated user; no extra config required.
    return warnings
  }

  if (integration === 'docusign') {
    const accountId = data.accountId
    if (accountId !== undefined && typeof accountId !== 'string') warnings.push('DocuSign accountId must be text.')
    else if (badString(accountId)) warnings.push('DocuSign accountId is too long (500 characters maximum).')
    return warnings
  }

  if (integration === 'mailgun') {
    const domain = data.domain
    if (typeof domain !== 'string' || !domain.trim()) warnings.push('Mailgun trigger needs a domain (e.g. mg.example.com).')
    const event = data.event
    if (event !== undefined && typeof event !== 'string') warnings.push('Mailgun event filter must be text.')
    else if (badString(event)) warnings.push('Mailgun event filter is too long (500 characters maximum).')
    return warnings
  }

  if (integration === 'postmark') {
    const count = data.count
    if (count !== undefined && typeof count !== 'number') warnings.push('Postmark count must be a number.')
    return warnings
  }

  if (integration === 'gitlab') {
    const projectId = data.projectId
    if (typeof projectId !== 'string' || !projectId.trim()) warnings.push('GitLab trigger needs a projectId (numeric or url-encoded path).')
    const state = data.state
    if (state !== undefined && typeof state !== 'string') warnings.push('GitLab state filter must be text.')
    else if (badString(state)) warnings.push('GitLab state filter is too long (500 characters maximum).')
    return warnings
  }

  if (integration === 'vercel') {
    const projectId = data.projectId
    if (typeof projectId !== 'string' || !projectId.trim()) warnings.push('Vercel trigger needs a projectId (the Vercel project ID or name).')
    const teamId = data.teamId
    if (teamId !== undefined && typeof teamId !== 'string') warnings.push('Vercel teamId must be text.')
    else if (badString(teamId)) warnings.push('Vercel teamId is too long (500 characters maximum).')
    return warnings
  }

  if (integration === 'wise') {
    const profileId = data.profile_id
    if (profileId !== undefined && typeof profileId !== 'string') warnings.push('Wise profile_id must be text.')
    else if (badString(profileId)) warnings.push('Wise profile_id is too long (500 characters maximum).')
    return warnings
  }

  if (integration === 'amplitude') {
    const eventType = data.eventType
    if (typeof eventType !== 'string' || !eventType.trim()) warnings.push('Amplitude trigger needs an eventType in the trigger config.')
    const userId = data.userId
    if (typeof userId !== 'string' || !userId.trim()) warnings.push('Amplitude trigger needs a userId (the user whose events to poll for).')
    return warnings
  }

  if (integration === 'miro') {
    // Miro polls all boards the credential can see; no extra config required.
    return warnings
  }

  if (integration === 'google_analytics_4') {
    const propertyId = data.propertyId
    if (typeof propertyId !== 'string' || !propertyId.trim()) warnings.push('GA4 trigger needs a propertyId (the GA4 numeric property id).')
    const dimensions = data.dimensions
    if (!Array.isArray(dimensions) || dimensions.length === 0) warnings.push('GA4 trigger needs a dimensions array (e.g. [{name: "pagePath"}]).')
    const metrics = data.metrics
    if (!Array.isArray(metrics) || metrics.length === 0) warnings.push('GA4 trigger needs a metrics array (e.g. [{name: "sessions"}]).')
    return warnings
  }

  if (integration === 'plaid') {
    const accessToken = data.accessToken
    if (typeof accessToken !== 'string' || !accessToken.trim()) warnings.push('Plaid trigger needs an accessToken (the Plaid item\'s access token).')
    return warnings
  }

  if (integration === 'stripe_billing') { return warnings }
  if (integration === 'bigcommerce') {
    // store_hash and client id are credential fields, not node config.
    return warnings
  }
  if (integration === 'segment') {
    const sourceId = data.sourceId
    if (typeof sourceId !== 'string' || !sourceId.trim()) warnings.push('Segment trigger needs a sourceId in the config.')
    return warnings
  }
  if (integration === 'webflow') {
    const collectionId = data.collectionId
    if (typeof collectionId !== 'string' || !collectionId.trim()) warnings.push('Webflow trigger needs a collectionId in the config.')
    return warnings
  }
  if (integration === 'close_crm') { return warnings }
  if (integration === 'outreach') { return warnings }
  if (integration === 'mailerlite') { return warnings }
  if (integration === 'customer_io') { return warnings }
  if (integration === 'iterable') { return warnings }
  if (integration === 'smartsheet') {
    const sheetId = data.sheetId
    if (typeof sheetId !== 'string' || !sheetId.trim()) warnings.push('Smartsheet trigger needs a sheetId in the config.')
    return warnings
  }
  if (integration === 'coda') {
    const docId = data.docId
    if (typeof docId !== 'string' || !docId.trim()) warnings.push('Coda trigger needs a docId in the config.')
    const tableId = data.tableId
    if (typeof tableId !== 'string' || !tableId.trim()) warnings.push('Coda trigger needs a tableId in the config.')
    return warnings
  }
  if (integration === 'supabase') {
    const table = data.table
    if (typeof table !== 'string' || !table.trim()) warnings.push('Supabase trigger needs a table name in the config.')
    return warnings
  }
  if (integration === 'aircall') { return warnings }
  if (integration === 'ringcentral') { return warnings }
  if (integration === 'getresponse') { return warnings }

  if (integration === 'attentive') { return warnings }
  if (integration === 'front') { return warnings }
  if (integration === 'podium') { return warnings }
  if (integration === 'notion_databases') {
    const databaseId = data.databaseId
    if (typeof databaseId !== 'string' || !databaseId.trim()) warnings.push('Notion Databases trigger needs a databaseId in the config.')
    return warnings
  }
  if (integration === 'hubspot_deals') { return warnings }
  if (integration === 'posthog') {
    const projectId = data.projectId
    if (typeof projectId !== 'string' || !projectId.trim()) warnings.push('PostHog trigger needs a projectId in the config.')
    return warnings
  }
  if (integration === 'split') { return warnings }
  if (integration === 'linear_projects') { return warnings }
  if (integration === 'monday_updates') { return warnings }
  if (integration === 'freshdesk_tickets') {
    const site = data.site
    if (typeof site !== 'string' || !site.trim()) warnings.push('Freshdesk Tickets trigger needs the subdomain on the credential (site field).')
    return warnings
  }
  if (integration === 'typeform') return [...warnings, ...validateTypeformConfig(data)]
  if (integration === 'airtable') return [...warnings, ...validateAirtableConfig(data)]
  if (integration === 'google_drive') return [...warnings, ...validateDriveConfig(data)]

  return warnings
}

/** The event a given integration emits (the node exposes exactly one per integration). */
export function eventForIntegration(integration: EventTriggerIntegration) {
  return INTEGRATION_EVENTS[integration]
}

/** The default node config shown in the palette for an integration. */
export function defaultConfigForIntegration(integration: EventTriggerIntegration): Record<string, unknown> {
  if (integration === 'gmail') return { query: 'is:unread' }
  if (integration === 'google_sheets') return { spreadsheetId: '', range: SHEETS_RANGE_DEFAULT, headerRow: true }
  if (integration === 'github') return { repo: '', labels: '' }
  if (integration === 'telegram') return { chatIds: '' }
  if (integration === 'discord') return { channelId: '' }
  if (integration === 'slack') return { channelId: '', includeBots: false }
  if (integration === 'google_calendar') return { calendarId: 'primary', includeCancelled: false }
  if (integration === 'zendesk') return { subdomain: '' }
  if (integration === 'sentry') return { organizationSlug: '', project: '' }
  if (integration === 'monday') return { boardId: '' }
  if (integration === 'mixpanel') return { events: '', distinctId: '' }
  if (integration === 'pipedrive') return {}
  if (integration === 'woocommerce') return {}
  if (integration === 'linear') return {}
  if (integration === 'jira') return { cloudId: '', jql: '' }
  if (integration === 'asana') return { projectGid: '' }
  if (integration === 'notion') return { databaseId: '' }
  if (integration === 'clickup') return { listId: '' }
  if (integration === 'trello') return { listId: '' }
  if (integration === 'mailchimp') return { listId: '' }
  if (integration === 'klaviyo') return {}
  if (integration === 'convertkit') return {}
  if (integration === 'intercom') return {}
  if (integration === 'x') return {}
  if (integration === 'bluesky') return {}
  if (integration === 'mastodon') return {}
  if (integration === 'wordpress') return { ignoreOwnComments: true }
  if (integration === 'instagram') return {}
  if (integration === 'facebook_pages') return { watch: 'posts' }
  if (integration === 'facebook_messenger') return {}
  if (integration === 'facebook_lead_ads') return { formId: '' }
  if (integration === 'box') return { folderId: '0' }
  if (integration === 'todoist') return { projectId: '' }
  if (integration === 'basecamp') return { accountId: '', projectId: '', todolistId: '' }
  if (integration === 'greenhouse') return {}
  if (integration === 'lever') return {}
  if (integration === 'bamboohr') return {}
  if (integration === 'calendly') return {}
  if (integration === 'docusign') return { accountId: '' }
  if (integration === 'mailgun') return { domain: '', event: '' }
  if (integration === 'postmark') return {}
  if (integration === 'gitlab') return { projectId: '', state: 'opened' }
  if (integration === 'vercel') return { projectId: '', teamId: '', target: '' }
  if (integration === 'wise') return { profile_id: '' }
  if (integration === 'amplitude') return { eventType: '', userId: '' }
  if (integration === 'miro') return {}
  if (integration === 'google_analytics_4') return { propertyId: '', dimensions: [], metrics: [], startDate: '30daysAgo', endDate: 'today' }
  if (integration === 'plaid') return { accessToken: '', startDate: '', endDate: '' }
  if (integration === 'stripe_billing') return {}
  if (integration === 'bigcommerce') return {}
  if (integration === 'segment') return { sourceId: '' }
  if (integration === 'webflow') return { collectionId: '' }
  if (integration === 'close_crm') return {}
  if (integration === 'outreach') return {}
  if (integration === 'mailerlite') return {}
  if (integration === 'customer_io') return {}
  if (integration === 'iterable') return {}
  if (integration === 'smartsheet') return { sheetId: '' }
  if (integration === 'coda') return { docId: '', tableId: '' }
  if (integration === 'supabase') return { table: '' }
  if (integration === 'aircall') return {}
  if (integration === 'ringcentral') return {}
  if (integration === 'getresponse') return {}
  if (integration === 'attentive') return {}
  if (integration === 'front') return {}
  if (integration === 'podium') return {}
  if (integration === 'notion_databases') return { databaseId: '' }
  if (integration === 'hubspot_deals') return {}
  if (integration === 'posthog') return { projectId: '' }
  if (integration === 'split') return {}
  if (integration === 'linear_projects') return {}
  if (integration === 'monday_updates') return {}
  if (integration === 'freshdesk_tickets') return {}
  if (integration === 'rss') return { feedUrl: '' }
  if (integration === 'typeform') return { formId: '' }
  if (integration === 'airtable') return { baseId: '', table: '', view: '' }
  if (integration === 'google_drive') return { folderId: '' }
  return {}
}

export type { EventTriggerIntegration, EventTriggerProviderMap }
