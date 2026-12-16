import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import airtableConnector from './airtable'
import stripeConnector from './stripe'
import hubspotConnector from './hubspot'
import googleSheetsConnector from './google-sheets'
import googleCalendarConnector from './google-calendar'
import zendeskConnector from './zendesk'
import freshdeskConnector from './freshdesk'
import helpscoutConnector from './helpscout'
import notionConnector from './notion'
import twilioConnector from './twilio'
import githubConnector from './github'
import s3Connector from './s3'
import salesforceConnector from './salesforce'
import sendgridConnector from './sendgrid'
import openaiExtraConnector from './openai-extra'
import slackExtraConnector from './slack-extra'
import gmailExtraConnector from './gmail-extra'
import shopifyConnector from './shopify'
import paystackConnector from './paystack'
import flutterwaveConnector from './flutterwave'
import mpesaConnector from './mpesa'
import quickbooksConnector from './quickbooks'
import xeroConnector from './xero'
import calendlyConnector from './calendly'
import typeformConnector from './typeform'
import zoomConnector from './zoom'
import googleFormsConnector from './google-forms'
import jiraConnector from './jira'
import linearConnector from './linear'
import todoistConnector from './todoist'
import dropboxConnector from './dropbox'
import eventbriteConnector from './eventbrite'
import lumaConnector from './luma'
import redditConnector from './reddit'
import xConnector from './x'
import linkedinConnector from './linkedin'
import instagramConnector from './instagram'
import facebookLeadAdsConnector from './facebook-lead-ads'
import facebookPagesConnector from './facebook-pages'
import facebookMessengerConnector from './facebook-messenger'
import youtubeConnector from './youtube'
import tiktokConnector from './tiktok'
import mailchimpConnector from './mailchimp'
import asanaConnector from './asana'
import trelloConnector from './trello'
import clickupConnector from './clickup'
import klaviyoConnector from './klaviyo'
import teamsConnector from './teams'
import discordConnector from './discord'
import telegramConnector from './telegram'
import googleDriveConnector from './google-drive'
import paypalConnector from './paypal'
import monnifyConnector from './monnify'
import activecampaignConnector from './activecampaign'
import convertkitConnector from './convertkit'
import razorpayConnector from './razorpay'
import squareConnector from './square'
import woocommerceConnector from './woocommerce'
import wordpressConnector from './wordpress'
import postgresConnector from './databases/postgres'
import mysqlConnector from './databases/mysql'
import redisConnector from './databases/redis'
import cloudflareConnector from './cloudflare'
import odooConnector from './odoo'
import pipedriveConnector from './pipedrive'
import zohoCrmConnector from './zoho-crm'
import intercomConnector from './intercom'
import sentryConnector from './sentry'
import twilioVoiceConnector from './twilio-voice'
import basecampConnector from './basecamp'
import brevoConnector from './brevo'
import constantContactConnector from './constant-contact'
import greenhouseConnector from './greenhouse'
import leverConnector from './lever'
import bambooHrConnector from './bamboohr'
import gustoConnector from './gusto'
import mixpanelConnector from './mixpanel'
import boxConnector from './box'
import mondayConnector from './monday'
import docusignConnector from './docusign'
import mailgunConnector from './mailgun'
import postmarkConnector from './postmark'
import ga4Connector from './google-analytics-4'
import plaidConnector from './plaid'
import gitlabConnector from './gitlab'
import vercelConnector from './vercel'
import wiseConnector from './wise'
import amplitudeConnector from './amplitude'
import miroConnector from './miro'
import segmentConnector from './segment'
import cloudinaryConnector from './cloudinary'
import bigcommerceConnector from './bigcommerce'
import mailerliteConnector from './mailerlite'
import closeCrmConnector from './close-crm'
import workableConnector from './workable'
import deelConnector from './deel'
import personioConnector from './personio'
import stripeBillingConnector from './stripe-billing'
import supabaseConnector from './supabase'
import smartsheetConnector from './smartsheet'
import codaConnector from './coda'
import copperCrmConnector from './copper-crm'
import aircallConnector from './aircall'
import ringcentralConnector from './ringcentral'
import onesignalConnector from './onesignal'
import customerioConnector from './customer-io'
import iterableConnector from './iterable'
import getresponseConnector from './getresponse'
import omnisendConnector from './omnisend'
import gotowebinarConnector from './gotowebinar'
import pandadocConnector from './pandadoc'
import outreachConnector from './outreach'
import ahaConnector from './aha'
import webflowConnector from './webflow'
import outlookConnector from './outlook'
import whatsappConnector from './whatsapp'
import posthogConnector from './posthog'
import zohoBooksConnector from './zoho-books'
import attentiveConnector from './attentive'
import frontConnector from './front'
import podiumConnector from './podium'
import notionDatabasesConnector from './notion-databases'
import hubspotDealsConnector from './hubspot-deals'
import splitConnector from './split'
import linearProjectsConnector from './linear-projects'
import mondayUpdatesConnector from './monday-updates'
import freshdeskTicketsConnector from './freshdesk-tickets'
// Wave 9 imports
import pinterestConnector from './pinterest'
import etsyConnector from './etsy'
import magentoConnector from './magento'
import marketoConnector from './marketo'
import pardotConnector from './pardot'
import insightlyConnector from './insightly'
import capsuleCrmConnector from './capsule-crm'
import bitbucketConnector from './bitbucket'
import circleCiConnector from './circle-ci'
import jenkinsConnector from './jenkins'
import dockerHubConnector from './docker-hub'
import onedriveConnector from './onedrive'
import threadsConnector from './threads'
import blueskyConnector from './bluesky'
import brexConnector from './brex'
import rampConnector from './ramp'
import hibobConnector from './hibob'
import ripplingConnector from './rippling'
import crispConnector from './crisp'
// Wave 10 imports
import chargebeeConnector from './chargebee'
import recurlyConnector from './recurly'
import chargifyConnector from './chargify'
import gohighlevelConnector from './gohighlevel'
import keapConnector from './keap'
import ontraportConnector from './ontraport'
import datadogConnector from './datadog'
import newRelicConnector from './new-relic'
import pagerdutyConnector from './pagerduty'
import statuspageConnector from './statuspage'
import twitchConnector from './twitch'
import mastodonConnector from './mastodon'
import googleDocsConnector from './google-docs'
import googleSlidesConnector from './google-slides'
import googleMeetConnector from './google-meet'
import squarespaceConnector from './squarespace'
import workdayConnector from './workday'
import nocodbConnector from './nocodb'
import baserowConnector from './baserow'
import moosendConnector from './moosend'
import mandrillConnector from './mandrill'
// Wave 11 imports
import shipstationConnector from './shipstation'
import shippoConnector from './shippo'
import printfulConnector from './printful'
import printifyConnector from './printify'
import taxjarConnector from './taxjar'
import avalaraConnector from './avalara'
import deputyConnector from './deputy'
import whenIWorkConnector from './when-i-work'
import homebaseConnector from './homebase'
import connecteamConnector from './connecteam'
import clickupExtraConnector from './clickup-extra'
import smartsheetExtraConnector from './smartsheet-extra'
import amplitudeExtraConnector from './amplitude-extra'
import crispExtraConnector from './crisp-extra'
import pipedriveExtraConnector from './pipedrive-extra'
import quickbooksExtraConnector from './quickbooks-extra'
import vercelExtraConnector from './vercel-extra'
import redditExtraConnector from './reddit-extra'
import mailchimpExtraConnector from './mailchimp-extra'
import boxExtraConnector from './box-extra'
import freshdeskExtraConnector from './freshdesk-extra'
import mondayExtraConnector from './monday-extra'
import supabaseExtraConnector from './supabase-extra'
import sendgridExtraConnector from './sendgrid-extra'
import mixpanelExtraConnector from './mixpanel-extra'
import closeCrmExtraConnector from './close-crm-extra'
import sentryExtraConnector from './sentry-extra'
import twilioExtraConnector from './twilio-extra'
import todoistExtraConnector from './todoist-extra'
import woocommerceExtraConnector from './woocommerce-extra'
import figmaConnector from './figma'
import iftttConnector from './ifttt'
import vimeoConnector from './vimeo'
import wufooConnector from './wufoo'
import harvestConnector from './harvest'
import calendlyExtraConnector from './calendly-extra'
import apiProxyConnector from './api-proxy'
import webhookSenderConnector from './webhook-sender'
import httpPollerConnector from './http-poller'
// Final 3 to reach 200+
import splitwiseConnector from './splitwise'
import pocketConnector from './pocket'
import unsplashConnector from './unsplash'
import { getCircuitBreaker, CircuitOpenError } from '../circuit-breaker'
import { normalizeProviderResponse } from './provider-error'
import { isReadOperationKey } from '@/lib/write-operations'
import { clearProbeFailure, takeProbeFailure } from './probe-diagnostics'
import logger from '@/lib/logger'

class RetryableConnectorError extends Error {
  constructor(public readonly response: ConnectorResponse) {
    super(response.error || 'Connector operation failed')
    this.name = 'RetryableConnectorError'
  }
}

/**
 * Unified connector registry.
 * All integration operations are dispatched through here.
 * Each connector module knows how to talk to its respective API.
 */

// Maps: integration_key -> operation_key -> connector
// A single integration can have multiple connector modules (e.g., slack has slack-extra)
const operationRegistry = new Map<string, Map<string, { connector: ConnectorDefinition; execute: (ctx: ConnectorContext, input: Record<string, unknown>) => Promise<ConnectorResponse> }>>()

const connectorList: ConnectorDefinition[] = [
  airtableConnector,
  stripeConnector,
  hubspotConnector,
  googleSheetsConnector,
  googleCalendarConnector,
  zendeskConnector,
  freshdeskConnector,
  helpscoutConnector,
  notionConnector,
  twilioConnector,
  githubConnector,
  s3Connector,
  salesforceConnector,
  sendgridConnector,
  openaiExtraConnector,
  slackExtraConnector,
  gmailExtraConnector,
  shopifyConnector,
  paystackConnector,
  flutterwaveConnector,
  mpesaConnector,
  quickbooksConnector,
  xeroConnector,
  calendlyConnector,
  typeformConnector,
  zoomConnector,
  googleFormsConnector,
  jiraConnector,
  linearConnector,
  todoistConnector,
  dropboxConnector,
  eventbriteConnector,
  lumaConnector,
  redditConnector,
  xConnector,
  linkedinConnector,
  instagramConnector,
  facebookLeadAdsConnector,
  facebookPagesConnector,
  facebookMessengerConnector,
  youtubeConnector,
  tiktokConnector,
  mailchimpConnector,
  asanaConnector,
  trelloConnector,
  clickupConnector,
  klaviyoConnector,
  teamsConnector,
  discordConnector,
  telegramConnector,
  googleDriveConnector,
  paypalConnector,
  monnifyConnector,
  activecampaignConnector,
  convertkitConnector,
  razorpayConnector,
  squareConnector,
  woocommerceConnector,
  wordpressConnector,
  postgresConnector,
  mysqlConnector,
  redisConnector,
  cloudflareConnector,
  odooConnector,
  pipedriveConnector,
  zohoCrmConnector,
  intercomConnector,
  sentryConnector,
  twilioVoiceConnector,
  basecampConnector,
  brevoConnector,
  constantContactConnector,
  greenhouseConnector,
  leverConnector,
  bambooHrConnector,
  gustoConnector,
  mixpanelConnector,
  boxConnector,
  mondayConnector,
  docusignConnector,
  mailgunConnector,
  postmarkConnector,
  ga4Connector,
  plaidConnector,
  gitlabConnector,
  vercelConnector,
  wiseConnector,
  amplitudeConnector,
  miroConnector,
  segmentConnector,
  cloudinaryConnector,
  bigcommerceConnector,
  mailerliteConnector,
  closeCrmConnector,
  workableConnector,
  deelConnector,
  personioConnector,
  stripeBillingConnector,
  supabaseConnector,
  smartsheetConnector,
  codaConnector,
  copperCrmConnector,
  aircallConnector,
  ringcentralConnector,
  onesignalConnector,
  customerioConnector,
  iterableConnector,
  getresponseConnector,
  omnisendConnector,
  gotowebinarConnector,
  pandadocConnector,
  outreachConnector,
  ahaConnector,
  webflowConnector,
  outlookConnector,
  whatsappConnector,
  posthogConnector,
  zohoBooksConnector,
  attentiveConnector,
  frontConnector,
  podiumConnector,
  notionDatabasesConnector,
  // Wave 9 connectors — pushing past 200 integrations
  pinterestConnector,
  etsyConnector,
  magentoConnector,
  marketoConnector,
  pardotConnector,
  insightlyConnector,
  capsuleCrmConnector,
  bitbucketConnector,
  circleCiConnector,
  jenkinsConnector,
  dockerHubConnector,
  onedriveConnector,
  threadsConnector,
  blueskyConnector,
  brexConnector,
  rampConnector,
  hibobConnector,
  ripplingConnector,
  crispConnector,
  // Wave 10 connectors
  chargebeeConnector,
  recurlyConnector,
  chargifyConnector,
  gohighlevelConnector,
  keapConnector,
  ontraportConnector,
  datadogConnector,
  newRelicConnector,
  pagerdutyConnector,
  statuspageConnector,
  twitchConnector,
  mastodonConnector,
  googleDocsConnector,
  googleSlidesConnector,
  googleMeetConnector,
  squarespaceConnector,
  workdayConnector,
  nocodbConnector,
  baserowConnector,
  moosendConnector,
  mandrillConnector,
  // Wave 11 connectors
  shipstationConnector,
  shippoConnector,
  printfulConnector,
  printifyConnector,
  taxjarConnector,
  avalaraConnector,
  deputyConnector,
  whenIWorkConnector,
  homebaseConnector,
  connecteamConnector,
  clickupExtraConnector,
  smartsheetExtraConnector,
  amplitudeExtraConnector,
  crispExtraConnector,
  pipedriveExtraConnector,
  quickbooksExtraConnector,
  vercelExtraConnector,
  redditExtraConnector,
  mailchimpExtraConnector,
  boxExtraConnector,
  freshdeskExtraConnector,
  mondayExtraConnector,
  supabaseExtraConnector,
  sendgridExtraConnector,
  mixpanelExtraConnector,
  closeCrmExtraConnector,
  sentryExtraConnector,
  twilioExtraConnector,
  todoistExtraConnector,
  woocommerceExtraConnector,
  figmaConnector,
  iftttConnector,
  vimeoConnector,
  wufooConnector,
  harvestConnector,
  calendlyExtraConnector,
  apiProxyConnector,
  webhookSenderConnector,
  httpPollerConnector,
  // Final 3 to reach 200+
  splitwiseConnector,
  pocketConnector,
  unsplashConnector,
  hubspotDealsConnector,
  splitConnector,
  linearProjectsConnector,
  mondayUpdatesConnector,
  freshdeskTicketsConnector,
]

function registerConnector(connector: ConnectorDefinition): void {
  if (!operationRegistry.has(connector.key)) {
    operationRegistry.set(connector.key, new Map())
  }
  const ops = operationRegistry.get(connector.key)!
  for (const [opKey, opDef] of Object.entries(connector.operations)) {
    ops.set(opKey, { connector, execute: opDef.execute })
  }
}

for (const c of connectorList) {
  registerConnector(c)
}

/**
 * Execute an integration operation using the connector registry.
 * Returns a clear error when no connector operation is registered.
 */
export async function executeOperation(
  integrationKey: string,
  operation: string,
  ctx: ConnectorContext,
  input: Record<string, unknown>,
): Promise<ConnectorResponse> {
  const ops = operationRegistry.get(integrationKey)
  if (ops) {
    const entry = ops.get(operation)
    if (entry) {
      const opDef = entry.connector.operations[operation]
      const timeout = opDef?.timeoutMs || 60000
      const breakerKey = `${integrationKey}.${operation}`
      // Anything not explicitly read-only is treated as a mutation. This mirrors
      // integration_action's fail-closed write classification.
      const mayMutate = !isReadOperationKey(operation)

      try {
        const breaker = getCircuitBreaker(breakerKey)
        const controller = new AbortController()
        const onParentAbort = () => controller.abort()
        if (ctx.signal) {
          if (ctx.signal.aborted) controller.abort()
          else ctx.signal.addEventListener('abort', onParentAbort, { once: true })
        }
        const timer = setTimeout(() => controller.abort(), timeout)
        try {
          const operationContext: ConnectorContext = { ...ctx, signal: controller.signal }
          const result = await breaker.execute(breakerKey, async () => {
            // Provider outcome normalization (Phase 2 work package 2.6, see
            // connectors/provider-error.ts): fills the stable error-code
            // taxonomy and retryability into the uniform connector failure
            // template. Connector-set codes and retryable flags always win;
            // a retryable outcome below throws RetryableConnectorError and
            // is what makes sustained rate limits count toward and open the
            // operation's circuit breaker instead of being hammered forever.
            const response = normalizeProviderResponse(await entry.execute(operationContext, input), mayMutate)
            // Some connector adapters catch AbortError internally and return an
            // untyped failure. If the operation signal was aborted, that response
            // cannot prove a mutation was rejected.
            if (mayMutate && controller.signal.aborted && response.error) {
              return {
                ...response,
                code: 'PROVIDER_OUTCOME_UNKNOWN',
                retryable: false,
              }
            }
            if (response.error && response.retryable) {
              throw new RetryableConnectorError(response)
            }
            return response
          })
          return result
        } finally {
          clearTimeout(timer)
          ctx.signal?.removeEventListener('abort', onParentAbort)
          controller.abort()
        }
      } catch (err) {
        if (err instanceof CircuitOpenError) {
          return { data: null, error: err.message, code: 'CIRCUIT_OPEN', retryable: false }
        }
        if (err instanceof RetryableConnectorError) {
          logger.warn({ integrationKey, operation, err: err.message }, 'Retryable connector failure')
          return err.response
        }
        logger.error({ integrationKey, operation, err }, 'Connector execution failed')
        if (mayMutate) {
          return {
            data: null,
            error: 'The connector did not return a definitive result for this mutation. The provider may have applied it; reconcile the target system before retrying.',
            code: 'PROVIDER_OUTCOME_UNKNOWN',
            retryable: false,
          }
        }
        return {
          data: null,
          error: err instanceof Error ? err.message : 'Operation failed',
          retryable: false,
        }
      }
    }
  }

  // No connector found — return a clear error
  return {
    data: null,
    error: `No connector implementation for '${integrationKey}.${operation}'. Available operations: ${ops ? [...ops.keys()].join(', ') : 'none'}`,
  }
}

/**
 * Test a connection for an integration.
 *
 * AUDIT fix: the boolean return threw away every diagnostic — connectors
 * record their failure reason into the probe-diagnostics sink, which is
 * consumed here so testCredential can store a real last_error.
 */
export async function testConnection(
  integrationKey: string,
  ctx: ConnectorContext,
): Promise<{ ok: boolean; reason?: string }> {
  for (const c of connectorList) {
    if (c.key === integrationKey && c.testConnection) {
      clearProbeFailure(integrationKey)
      const ok = await c.testConnection(ctx)
      if (ok) return { ok: true }
      return { ok: false, reason: takeProbeFailure(integrationKey) }
    }
  }
  return { ok: false, reason: `Unknown integration '${integrationKey}'` }
}

/**
 * List all registered operations for an integration.
 */
export function listOperations(integrationKey: string): string[] {
  const ops = operationRegistry.get(integrationKey)
  return ops ? [...ops.keys()] : []
}

/**
 * List all registered connectors.
 */
export function listConnectors(): ConnectorDefinition[] {
  return connectorList
}

export { type ConnectorContext, type ConnectorResponse }
