/**
 * Webhook registration service.
 *
 * When a user creates a `webhook_trigger` node, LaylaFlow generates a
 * webhook URL ({APP_URL}/api/webhooks/{path}) and a signing secret. The
 * user then needs to register that URL with the provider so the provider
 * starts sending events. This service automates the registration call
 * for providers that support programmatic webhook registration.
 *
 * Providers that DON'T support programmatic registration (GitHub, Shopify,
 * Calendly, Typeform, Mailchimp, Klaviyo) require the user to paste the
 * webhook URL manually in the provider's dashboard. This service returns
 * clear instructions for those.
 *
 * Providers that DO support programmatic registration:
 *   Stripe, Twilio, PayPal, Razorpay, Intercom, Discord, Telegram,
 *   BigCommerce, Webflow
 *
 * API references:
 *   Stripe:    POST /v1/webhook_endpoints
 *   Twilio:    no registration needed (webhooks are ad-hoc per call)
 *   PayPal:    POST /v1/notifications/webhooks
 *   Razorpay:  POST /v1/webhooks
 *   Intercom:  POST /api/v1/subscriptions
 *   Discord:   POST /applications/{app_id}/webhooks (bot channel webhooks)
 *   Telegram:  POST /bot{token}/setWebhook
 *   BigCommerce: POST /stores/{hash}/v3/hooks
 *   Webflow:    POST /webhooks
 */

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import logger from '@/lib/logger'

export interface WebhookRegistrationRequest {
  /** The provider to register with (e.g. 'stripe', 'telegram'). */
  provider: string
  /** The webhook URL the provider should send events to. */
  webhookUrl: string
  /** The signing secret LaylaFlow generated for this webhook. */
  secret: string
  /** Provider-specific events to subscribe to (empty = all events). */
  events?: string[]
  /** The encrypted credential data (decrypted before calling). */
  credentialData: Record<string, unknown>
}

export interface WebhookRegistrationResult {
  success: boolean
  message: string
  /** The provider's webhook endpoint ID (if registration succeeded). */
  endpointId?: string
  /** Whether manual registration is required (provider doesn't support API registration). */
  manualRegistrationRequired?: boolean
  /** Instructions for manual registration (when manualRegistrationRequired is true). */
  manualInstructions?: string
}

/**
 * Register a webhook URL with a provider.
 *
 * For providers that support programmatic registration, this makes the
 * API call and returns the endpoint ID. For providers that don't, it
 * returns manualRegistrationRequired with instructions.
 */
export async function registerWebhook(req: WebhookRegistrationRequest): Promise<WebhookRegistrationResult> {
  const { provider, webhookUrl, secret, events, credentialData } = req

  try {
    switch (provider) {
      case 'stripe':
        return await registerStripeWebhook(webhookUrl, secret, events, credentialData)
      case 'telegram':
        return await registerTelegramWebhook(webhookUrl, secret, credentialData)
      case 'razorpay':
        return await registerRazorpayWebhook(webhookUrl, secret, events, credentialData)
      case 'intercom':
        return await registerIntercomWebhook(webhookUrl, events, credentialData)
      case 'bigcommerce':
        return await registerBigCommerceWebhook(webhookUrl, events, credentialData)
      case 'webflow':
        return await registerWebflowWebhook(webhookUrl, events, credentialData)
      case 'paypal':
        return await registerPayPalWebhook(webhookUrl, events, credentialData)
      case 'discord':
        return await registerDiscordWebhook(webhookUrl, credentialData)
      case 'twilio':
        return { success: true, message: 'Twilio webhooks are ad-hoc per call; no registration needed. The webhook URL is set in the TwiML response.' }
      default:
        return {
          success: true,
          manualRegistrationRequired: true,
          message: `Provider ${provider} requires manual webhook registration.`,
          manualInstructions: getManualInstructions(provider, webhookUrl, events),
        }
    }
  } catch (err) {
    logger.error({ provider, err }, 'Webhook registration failed')
    return { success: false, message: err instanceof Error ? err.message : 'Webhook registration failed' }
  }
}

// ── Stripe ────────────────────────────────────────────────────────────

async function registerStripeWebhook(
  url: string, secret: string, events: string[] | undefined, cred: Record<string, unknown>,
): Promise<WebhookRegistrationResult> {
  const apiKey = String(cred.api_key || cred.apiKey || cred.accessToken || '')
  if (!apiKey) return { success: false, message: 'Stripe API key is required' }
  const body = new URLSearchParams({ url, 'enabled_events[]': events?.length ? events.join(',') : '*' })
  body.set('description', 'LaylaFlow webhook')
  const response = await fetchWithoutRedirects('https://api.stripe.com/v1/webhook_endpoints', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
    signal: AbortSignal.timeout(30000),
  })
  const data = await readBoundedJson(response)
  if (!response.ok) {
    const errObj = (data as Record<string, unknown>)?.error as Record<string, unknown> | undefined
    const errMsg = errObj && typeof errObj.message === 'string' ? errObj.message : `Stripe API error ${response.status}`
    return { success: false, message: errMsg }
  }
  return { success: true, message: 'Stripe webhook registered', endpointId: String((data as Record<string, unknown>).id) }
}

// ── Telegram ───────────────────────────────────────────────────────────

async function registerTelegramWebhook(
  url: string, secret: string, cred: Record<string, unknown>,
): Promise<WebhookRegistrationResult> {
  const token = String(cred.bot_token || cred.botToken || cred.api_key || cred.apiKey || '')
  if (!token) return { success: false, message: 'Telegram bot token is required' }
  const params = new URLSearchParams({ url })
  if (secret) params.set('secret_token', secret)
  const response = await fetchWithoutRedirects(`https://api.telegram.org/bot${token}/setWebhook?${params.toString()}`, {
    method: 'POST',
    signal: AbortSignal.timeout(30000),
  })
  const data = await readBoundedJson(response)
  if (!response.ok) {
    const errMsg = typeof (data as Record<string, unknown>)?.description === 'string' ? String((data as Record<string, unknown>).description) : `Telegram API error ${response.status}`
    return { success: false, message: errMsg }
  }
  return { success: true, message: 'Telegram webhook registered' }
}

// ── Razorpay ──────────────────────────────────────────────────────────

async function registerRazorpayWebhook(
  url: string, secret: string, events: string[] | undefined, cred: Record<string, unknown>,
): Promise<WebhookRegistrationResult> {
  const keyId = String(cred.key_id || cred.keyId || cred.api_key || cred.apiKey || '')
  const keySecret = String(cred.key_secret || cred.keySecret || cred.password || '')
  if (!keyId || !keySecret) return { success: false, message: 'Razorpay key_id and key_secret are required' }
  const body: Record<string, unknown> = { url, secret, active: true }
  if (events && events.length > 0) body.events = events
  const response = await fetchWithoutRedirects('https://api.razorpay.com/v1/webhooks', {
    method: 'POST',
    headers: { Authorization: 'Basic ' + Buffer.from(`${keyId}:${keySecret}`).toString('base64'), 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30000),
  })
  const data = await readBoundedJson(response)
  if (!response.ok) {
    const err = (data as Record<string, unknown>)?.error; const errMsg = typeof err === 'object' && err !== null ? String((err as Record<string, unknown>).description || '') : `Razorpay API error ${response.status}`
    return { success: false, message: errMsg }
  }
  return { success: true, message: 'Razorpay webhook registered', endpointId: String((data as Record<string, unknown>).id) }
}

// ── Intercom ──────────────────────────────────────────────────────────

async function registerIntercomWebhook(
  url: string, events: string[] | undefined, cred: Record<string, unknown>,
): Promise<WebhookRegistrationResult> {
  const token = String(cred.access_token || cred.accessToken || cred.api_key || cred.apiKey || '')
  if (!token) return { success: false, message: 'Intercom access token is required' }
  const body: Record<string, unknown> = { url, service_type: 'web' }
  if (events && events.length > 0) {
    body.topics = events
  } else {
    body.topics = ['conversation.created', 'conversation.replied', 'conversation.user.created']
  }
  const response = await fetchWithoutRedirects('https://api.intercom.io/subscriptions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json', 'Intercom-Version': '2.10' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30000),
  })
  const data = await readBoundedJson(response)
  if (!response.ok) return { success: false, message: `Intercom API error ${response.status}` }
  return { success: true, message: 'Intercom webhook registered', endpointId: String((data as Record<string, unknown>).id) }
}

// ── BigCommerce ────────────────────────────────────────────────────────

async function registerBigCommerceWebhook(
  url: string, events: string[] | undefined, cred: Record<string, unknown>,
): Promise<WebhookRegistrationResult> {
  const storeHash = String(cred.store_hash || cred.storeHash || cred.shop || '')
  if (!storeHash) return { success: false, message: 'BigCommerce store_hash is required' }
  const token = String(cred.access_token || cred.accessToken || cred.api_key || cred.apiKey || '')
  const clientId = String(cred.client_id || cred.clientId || '')
  if (!token || !clientId) return { success: false, message: 'BigCommerce access token and client_id are required' }
  const scope = events?.length ? events.join(',') : 'store/order/*'
  const body = { scope, destination: url, is_active: true }
  const response = await fetchWithoutRedirects(`https://api.bigcommerce.com/stores/${storeHash}/v3/hooks`, {
    method: 'POST',
    headers: { 'X-Auth-Token': token, 'X-Auth-Client': clientId, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30000),
  })
  const data = await readBoundedJson(response)
  if (!response.ok) return { success: false, message: `BigCommerce API error ${response.status}` }
  return { success: true, message: 'BigCommerce webhook registered', endpointId: String((data as Record<string, unknown>).id) }
}

// ── Webflow ───────────────────────────────────────────────────────────

async function registerWebflowWebhook(
  url: string, events: string[] | undefined, cred: Record<string, unknown>,
): Promise<WebhookRegistrationResult> {
  const token = String(cred.access_token || cred.accessToken || cred.api_key || cred.apiKey || '')
  if (!token) return { success: false, message: 'Webflow access token is required' }
  const triggerType = events?.[0] || 'collection_item_created'
  const body = { triggerType, url }
  const response = await fetchWithoutRedirects('https://api.webflow.com/webhooks', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json', 'accept-version': '1.0.0' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30000),
  })
  const data = await readBoundedJson(response)
  if (!response.ok) return { success: false, message: `Webflow API error ${response.status}` }
  return { success: true, message: 'Webflow webhook registered', endpointId: String((data as Record<string, unknown>)._id) }
}

// ── PayPal ─────────────────────────────────────────────────────────────

export async function registerPayPalWebhook(
  url: string, events: string[] | undefined, cred: Record<string, unknown>,
): Promise<WebhookRegistrationResult> {
  const clientId = String(cred.client_id || cred.clientId || cred.api_key || cred.apiKey || '')
  const clientSecret = String(cred.client_secret || cred.clientSecret || '')
  if (!clientId || !clientSecret) return { success: false, message: 'PayPal client_id and client_secret are required' }
  const sandbox = cred.sandbox === true || cred.sandbox === 'true' || cred.environment === 'sandbox'
  const base = sandbox ? 'https://api-m.sandbox.paypal.com' : 'https://api-m.paypal.com'
  // Get access token first
  const tokenResponse = await fetchWithoutRedirects(`${base}/v1/oauth2/token`, {
    method: 'POST',
    headers: { Authorization: 'Basic ' + Buffer.from(`${clientId}:${clientSecret}`).toString('base64'), 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'client_credentials', scope: 'https://uri.paypal.com/services/applications/webhooks https://uri.paypal.com/services/applications/verify-webhook-signature' }).toString(),
    signal: AbortSignal.timeout(30000),
  })
  const tokenData = await readBoundedJson(tokenResponse)
  if (!tokenResponse.ok) return { success: false, message: `PayPal auth error ${tokenResponse.status}` }
  const tokenRecord = tokenData as Record<string, unknown>
  const accessToken = String(tokenRecord.access_token || '')
  if (!accessToken) return { success: false, message: 'PayPal did not return an access token' }
  const grantedScopes = typeof tokenRecord.scope === 'string' ? tokenRecord.scope.split(/\\s+/) : []
  if (!grantedScopes.includes('https://uri.paypal.com/services/applications/webhooks')
    || !grantedScopes.includes('https://uri.paypal.com/services/applications/verify-webhook-signature')) {
    return { success: false, message: 'The PayPal app must have Webhooks and Verify Webhook Signature API permissions enabled' }
  }
  // Register webhook
  const eventTypes = events?.length ? events.map(e => ({ name: e })) : [{ name: '*' }]
  const body = { url, event_types: eventTypes }
  const response = await fetchWithoutRedirects(`${base}/v1/notifications/webhooks`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30000),
  })
  const data = await readBoundedJson(response)
  if (!response.ok) return { success: false, message: `PayPal API error ${response.status}` }
  const endpointId = typeof (data as Record<string, unknown>).id === 'string' ? String((data as Record<string, unknown>).id) : ''
  if (!endpointId) return { success: false, message: 'PayPal did not return a webhook ID' }
  return { success: true, message: 'PayPal webhook registered', endpointId }
}

export async function deletePayPalWebhook(
  webhookId: string,
  cred: Record<string, unknown>,
): Promise<void> {
  if (!/^[A-Za-z0-9_-]{5,200}$/.test(webhookId)) throw new Error('Invalid PayPal webhook ID')
  const clientId = String(cred.client_id || cred.clientId || cred.api_key || cred.apiKey || '')
  const clientSecret = String(cred.client_secret || cred.clientSecret || '')
  if (!clientId || !clientSecret) throw new Error('PayPal client_id and client_secret are required')
  const base = cred.sandbox === true || cred.sandbox === 'true' || cred.environment === 'sandbox'
    ? 'https://api-m.sandbox.paypal.com'
    : 'https://api-m.paypal.com'
  const tokenResponse = await fetchWithoutRedirects(`${base}/v1/oauth2/token`, {
    method: 'POST',
    headers: { Authorization: 'Basic ' + Buffer.from(`${clientId}:${clientSecret}`).toString('base64'), 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'grant_type=client_credentials',
    signal: AbortSignal.timeout(30000),
  })
  const tokenData = await readBoundedJson(tokenResponse)
  if (!tokenResponse.ok) throw new Error(`PayPal auth error ${tokenResponse.status}`)
  const accessToken = String((tokenData as Record<string, unknown>).access_token || '')
  if (!accessToken) throw new Error('PayPal did not return an access token')
  const response = await fetchWithoutRedirects(`${base}/v1/notifications/webhooks/${encodeURIComponent(webhookId)}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
    signal: AbortSignal.timeout(30000),
  })
  if (!response.ok && response.status !== 404) throw new Error(`PayPal webhook deletion failed (${response.status})`)
}

// ── Discord ────────────────────────────────────────────────────────────

async function registerDiscordWebhook(
  url: string, cred: Record<string, unknown>,
): Promise<WebhookRegistrationResult> {
  const botToken = String(cred.bot_token || cred.botToken || cred.api_key || cred.apiKey || '')
  const channelId = String(cred.channel_id || cred.channelId || '')
  if (!botToken || !channelId) return { success: false, message: 'Discord bot token and channel_id are required' }
  const body = { name: 'LaylaFlow Webhook' }
  const response = await fetchWithoutRedirects(`https://discord.com/api/v10/channels/${channelId}/webhooks`, {
    method: 'POST',
    headers: { Authorization: `Bot ${botToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30000),
  })
  const data = await readBoundedJson(response)
  if (!response.ok) {
    const msg = typeof (data as Record<string, unknown>)?.message === 'string' ? String((data as Record<string, unknown>).message) : `Discord API error ${response.status}`
    return { success: false, message: msg }
  }
  // Discord returns a webhook URL we need to store; the webhook URL is where messages are sent, not where events come FROM.
  // For Discord, "webhook triggers" actually mean the bot receives messages via Gateway WebSocket, not HTTP webhooks.
  // This registration creates a webhook that can POST to a channel — it's for sending, not receiving.
  return { success: true, message: 'Discord webhook created (for sending to the channel)', endpointId: String((data as Record<string, unknown>).id) }
}

// ── Manual registration instructions ──────────────────────────────────

function getManualInstructions(provider: string, url: string, events?: string[]): string {
  const eventList = events?.length ? ` (events: ${events.join(', ')})` : ''
  switch (provider) {
    case 'github':
      return `Go to your GitHub repo > Settings > Webhooks > Add webhook.\n\nPayload URL: ${url}\nContent type: application/json\nEvents: ${events?.length ? events.join(', ') : 'Send me everything'}${eventList}\nSecret: the signing secret shown in the LaylaFlow webhook node.`
    case 'shopify':
      return `Go to Shopify Admin > Settings > Notifications > Webhooks > Create webhook.\n\nURL: ${url}\nEvents: ${events?.length ? events.join(', ') : 'Order creation, Order updated'}${eventList}\n\nOr use the Shopify API: POST /admin/api/2024-01/webhooks.json with the webhook URL.`
    case 'calendly':
      return `Go to Calendly > Integrations > Webhooks > Add webhook.\n\nURL: ${url}\nEvents: ${events?.length ? events.join(', ') : 'invitee.created, invitee.canceled'}${eventList}\n\nOr use the Calendly API: POST /webhook_subscriptions with the webhook URL.`
    case 'typeform':
      return `Go to Typeform > Connect > Webhooks > Add webhook.\n\nURL: ${url}\n\nThe webhook secret is configured in Typeform's webhook settings.`
    case 'mailchimp':
      return `Go to Mailchimp > Audience > Settings > Webhooks > Create webhook.\n\nURL: ${url}\nEvents: ${events?.length ? events.join(', ') : 'subscribe, unsubscribe, email'}${eventList}`
    case 'klaviyo':
      return `Go to Klaviyo > Settings > Webhooks > Add webhook.\n\nURL: ${url}\nEvents: ${events?.length ? events.join(', ') : 'email.opened, email.clicked, email.bounced'}${eventList}`
    default:
      return `Register the webhook URL ${url} in the ${provider} dashboard${eventList}.`
  }
}
