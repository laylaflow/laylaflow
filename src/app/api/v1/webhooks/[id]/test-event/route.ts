import crypto from 'node:crypto'
import { createHandlers, ok, badRequest, notFound, serverError, verifyOrgAccess, requireOrgRole } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { decryptCredentialAsync } from '@/services/credential-vault'
import { handleIncomingWebhook } from '@/services/webhook-handler'
import logger from '@/lib/logger'

export type WebhookTestProvider =
  | 'hmac_sha256' | 'stripe' | 'github' | 'shopify' | 'telegram'
  | 'calendly' | 'typeform' | 'twilio' | 'razorpay' | 'bigcommerce'
  | 'mailchimp' | 'klaviyo' | 'intercom' | 'webflow' | 'meta'

const SUPPORTED_TEST_PROVIDERS: readonly WebhookTestProvider[] = [
  'hmac_sha256', 'stripe', 'github', 'shopify', 'telegram',
  'calendly', 'typeform', 'twilio', 'razorpay', 'bigcommerce',
  'mailchimp', 'klaviyo', 'intercom', 'webflow', 'meta',
]

const DEFAULT_EVENT_TYPES: Record<WebhookTestProvider, string> = {
  hmac_sha256: 'laylaflow.test',
  stripe: 'payment_intent.succeeded',
  github: 'push',
  shopify: 'orders/create',
  telegram: 'message',
  calendly: 'invitee.created',
  typeform: 'form_response',
  twilio: 'message.received',
  razorpay: 'payment.captured',
  bigcommerce: 'store/order/created',
  mailchimp: 'subscribe',
  klaviyo: 'event:klaviyo.email_delivered',
  intercom: 'conversation.created',
  webflow: 'form_submission',
  meta: 'messages',
}

function hmac(secret: string, value: string, digest: 'hex' | 'base64' = 'hex', algorithm: 'sha256' | 'sha1' = 'sha256') {
  return crypto.createHmac(algorithm, secret).update(value).digest(digest)
}

/** Build a synthetic request using the exact signature contract consumed by production ingress. */
export function buildTestDelivery(provider: WebhookTestProvider, eventType: string, secret: string, webhookPath = 'test') {
  const unique = crypto.randomUUID()
  const now = Math.floor(Date.now() / 1000)
  const payload: Record<string, unknown> = provider === 'stripe'
    ? { id: `evt_test_${unique.replaceAll('-', '')}`, object: 'event', type: eventType, livemode: false, created: now, data: { object: { id: `test_${unique}`, object: 'test_object' } } }
    : provider === 'github'
      ? { action: 'opened', sender: { login: 'laylaflow-test' }, repository: { full_name: 'laylaflow/test' }, test: true, event_id: unique }
      : provider === 'shopify'
        ? { id: Date.now(), test: true, event_id: unique, topic: eventType, shop_domain: 'laylaflow-test.myshopify.com' }
        : provider === 'telegram'
          ? {
            update_id: Date.now(),
            [eventType]: eventType === 'callback_query'
              ? { id: `test_${unique}`, from: { id: 1, is_bot: false, first_name: 'LaylaFlow Test' }, data: 'laylaflow_test', message: { message_id: 1, date: now, chat: { id: 1, type: 'private' }, text: 'LaylaFlow test event' } }
              : { message_id: 1, date: now, chat: { id: 1, type: 'private' }, text: 'LaylaFlow test event', from: { id: 1, is_bot: false, first_name: 'LaylaFlow Test' }, test: true },
          }
          : provider === 'calendly'
            ? { event: eventType, created_at: new Date().toISOString(), created_by: 'https://api.calendly.com/users/laylaflow-test', payload: { uri: `https://api.calendly.com/scheduled_events/test/invitees/${unique}`, test: true } }
            : provider === 'typeform'
              ? { event_id: unique, event_type: 'form_response', form_response: { form_id: 'laylaflow-test', token: unique, submitted_at: new Date().toISOString(), answers: [] } }
              : provider === 'twilio'
                ? { type: eventType, event_type: eventType, message_sid: `SM${unique.replaceAll('-', '')}`, test: true, body: 'LaylaFlow test message' }
                : provider === 'razorpay'
                  ? { entity: 'event', account_id: 'acc_laylaflow_test', event: eventType, contains: ['payment'], created_at: now, payload: { payment: { entity: { id: `pay_test_${unique}`, amount: 100, currency: 'INR' } } } }
                  : provider === 'bigcommerce'
                    ? { producer: 'stores/laylaflowtest', hash: crypto.createHash('sha1').update(JSON.stringify({ id: 1, type: 'order' })).digest('hex'), created_at: now, store_id: '123456', scope: eventType, data: { id: 1, type: 'order' } }
                    : provider === 'mailchimp'
                      ? { type: eventType, event_type: eventType, fired_at: new Date().toISOString(), data: { id: unique, email: 'test@example.invalid' }, test: true }
                      : provider === 'klaviyo'
                        ? {
                          data: [{
                            external_id: unique,
                            payload: { data: { type: 'event', id: unique, attributes: { timestamp: now, event_properties: { test: true } } } },
                            topic: eventType,
                          }],
                          meta: {
                            klaviyo_webhook_id: unique,
                            timestamp: new Date(now * 1000).toISOString(),
                            klaviyo_account_id: 'laylaflow-test',
                          },
                        }
                        : provider === 'intercom'
                          ? {
                            type: 'notification_event',
                            id: `notif_${unique}`,
                            topic: eventType,
                            app_id: 'laylaflow-test',
                            data: { type: 'notification_event_data', item: { id: unique, type: 'conversation' } },
                          }
                          : provider === 'meta'
                            ? { object: 'whatsapp_business_account', entry: [{ id: 'laylaflow-test', changes: [{ field: eventType, value: { messaging_product: 'whatsapp', metadata: { display_phone_number: '15557654321', phone_number_id: 'laylaflow-test' }, contacts: [{ profile: { name: 'LaylaFlow Test' }, wa_id: '15551234567' }], messages: [{ from: '15551234567', id: `wamid.${unique}`, timestamp: String(now), type: 'text', text: { body: 'LaylaFlow test message' } }] } }] }] }
                          : provider === 'webflow'
                            ? { type: eventType, event_type: eventType, triggerType: eventType, payload: { id: unique, siteId: 'laylaflow-test', test: true } }
                            : { id: `test_${unique}`, type: eventType, test: true, event_id: unique, data: { message: 'LaylaFlow webhook test event' } }

  const body = provider === 'mailchimp'
    ? new URLSearchParams({
      type: eventType,
      fired_at: new Date(now * 1000).toISOString(),
      'data[id]': unique,
      'data[email]': 'test@example.invalid',
    }).toString()
    : provider === 'twilio'
    ? new URLSearchParams({
      EventType: eventType,
      MessageSid: `SM${unique.replaceAll('-', '')}`,
      From: '+15551234567',
      To: '+15557654321',
      Body: 'LaylaFlow test message',
      NumMedia: '0',
    }).toString()
    : JSON.stringify(payload)
  const headers = new Headers({
    'content-type': provider === 'twilio' || provider === 'mailchimp' ? 'application/x-www-form-urlencoded' : 'application/json',
    'user-agent': 'LaylaFlow-Webhook-Test/1.0',
    host: 'laylaflow.test',
    'x-forwarded-proto': 'https',
  })

  if (provider === 'stripe') {
    headers.set('stripe-signature', `t=${now},v1=${hmac(secret, `${now}.${body}`)}`)
  } else if (provider === 'github') {
    headers.set('x-hub-signature-256', `sha256=${hmac(secret, body)}`)
    headers.set('x-github-event', eventType)
    headers.set('x-github-delivery', unique)
  } else if (provider === 'shopify') {
    headers.set('x-shopify-hmac-sha256', hmac(secret, body, 'base64'))
    headers.set('x-shopify-topic', eventType)
    headers.set('x-shopify-webhook-id', unique)
  } else if (provider === 'telegram') {
    headers.set('x-telegram-bot-api-secret-token', secret)
  } else if (provider === 'calendly') {
    headers.set('calendly-webhook-signature', `t=${now},v1=${hmac(secret, `${now}.${body}`)}`)
  } else if (provider === 'typeform') {
    headers.set('typeform-signature', 'sha256=' + hmac(secret, body, 'base64'))
  } else if (provider === 'twilio') {
    const url = `https://laylaflow.test/api/webhooks/${webhookPath}`
    const params = new URLSearchParams(body)
    const signed = url + Array.from(params.entries())
      .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
      .map(([key, value]) => key + value)
      .join('')
    headers.set('x-twilio-signature', hmac(secret, signed, 'base64', 'sha1'))
  } else if (provider === 'razorpay') {
    headers.set('x-razorpay-signature', hmac(secret, body))
  } else if (provider === 'bigcommerce') {
    const messageId = 'msg_' + unique.replaceAll('-', '')
    const timestamp = String(now)
    headers.set('webhook-id', messageId)
    headers.set('webhook-timestamp', timestamp)
    headers.set('webhook-signature', 'v1,' + hmac(secret, messageId + '.' + timestamp + '.' + body, 'base64'))
  } else if (provider === 'mailchimp') {
    headers.set('x-mailchimp-signature', `t=${now},v1=${hmac(secret, `${now}.${body}`)}`)
  } else if (provider === 'klaviyo') {
    const timestamp = new Date(now * 1000).toUTCString()
    headers.set('klaviyo-timestamp', timestamp)
    headers.set('klaviyo-webhook-id', unique)
    headers.set('klaviyo-signature', hmac(secret, body + timestamp))
  } else if (provider === 'intercom') {
    headers.set('x-hub-signature', `sha1=${hmac(secret, body, 'hex', 'sha1')}`)
  } else if (provider === 'meta') {
    headers.set('x-hub-signature-256', `sha256=${hmac(secret, body)}`)
  } else if (provider === 'webflow') {
    const timestamp = String(Date.now())
    headers.set('x-webflow-timestamp', timestamp)
    headers.set('x-webflow-signature', hmac(secret, `${timestamp}:${body}`))
  } else {
    const timestamp = String(now)
    headers.set('x-webhook-timestamp', timestamp)
    headers.set('x-webhook-signature', hmac(secret, `${timestamp}.${body}`))
  }

  return { body, headers }
}

const handlers = createHandlers({
  async POST(_req, ctx, params) {
    const denial = requireOrgRole(ctx, ['owner', 'admin'])
    if (denial) return denial

    const webhook = await verifyOrgAccess(TABLES.webhooks, params.id, ctx.orgId)
    if (!webhook) return notFound('Webhook not found')

    const provider = String(webhook.signature_type || webhook.integration_id || 'hmac_sha256')
    if (!SUPPORTED_TEST_PROVIDERS.includes(provider as WebhookTestProvider)) {
      return badRequest('Unsupported webhook test provider')
    }
    const typedProvider = provider as WebhookTestProvider
    if (webhook.is_active !== true) return badRequest('Activate this webhook endpoint before sending a test event')

    const eventTypes = Array.isArray(webhook.event_types)
      ? webhook.event_types.filter((value): value is string => typeof value === 'string' && value.length > 0)
      : []
    const eventType = eventTypes[0] || DEFAULT_EVENT_TYPES[typedProvider]

    const { data: secretRow, error: secretError } = await supabaseAdmin
      .from(TABLES.webhooks)
      .select('secret, secret_encrypted')
      .eq('id', params.id)
      .eq('project_id', String(webhook.project_id))
      .maybeSingle()
    if (secretError || !secretRow) {
      logger.error({ secretError: secretError instanceof Error ? secretError.message : 'Secret lookup failed', webhookId: params.id }, 'Unable to load webhook test signing secret')
      return serverError('Unable to load the webhook signing secret')
    }

    let secret: string | null = typeof secretRow.secret === 'string' ? secretRow.secret : null
    if (typeof secretRow.secret_encrypted === 'string') {
      try {
        const decrypted = await decryptCredentialAsync(secretRow.secret_encrypted)
        secret = typeof decrypted.value === 'string' ? decrypted.value : null
      } catch (error) {
        logger.error({ error, webhookId: params.id }, 'Unable to decrypt webhook test signing secret')
        return serverError('Unable to decrypt the webhook signing secret')
      }
    }
    if (!secret) return serverError('Webhook signing secret is not configured')

    const { body, headers } = buildTestDelivery(typedProvider, eventType, secret, String(webhook.path))
    const requestUrl = `https://laylaflow.test/api/webhooks/${webhook.path}`
    const result = await handleIncomingWebhook(String(webhook.path), body, headers, requestUrl)
    logger.info({
      webhookId: params.id,
      provider: typedProvider,
      eventType,
      accepted: result.success,
      statusCode: result.statusCode,
      executionId: result.executionId || null,
    }, 'Webhook test event processed through production ingress handler')

    return ok({
      accepted: result.success,
      message: result.message,
      statusCode: result.statusCode || (result.success ? 200 : 500),
      executionId: result.executionId || null,
      provider: typedProvider,
      eventType,
      recordedInDeliveryHistory: result.success && Boolean(result.executionId),
    })
  },
})

export const { POST } = handlers
