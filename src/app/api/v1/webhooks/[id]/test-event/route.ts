import crypto from 'node:crypto'
import { createHandlers, ok, badRequest, notFound, serverError, verifyOrgAccess, requireOrgRole } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { decryptCredentialAsync } from '@/services/credential-vault'
import { handleIncomingWebhook } from '@/services/webhook-handler'
import logger from '@/lib/logger'

type Provider = 'hmac_sha256' | 'stripe' | 'github' | 'shopify' | 'telegram'

function buildTestDelivery(provider: Provider, eventType: string, secret: string) {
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
              ? { id: `test_${unique}`, from: { id: 1, is_bot: false, first_name: 'LaylaFlow Test' }, data: 'laylaflow_test', message: { message_id: 1, date: now, chat: { id: 1, type: 'private' }, text: 'FlowPilot test event' } }
              : { message_id: 1, date: now, chat: { id: 1, type: 'private' }, text: 'FlowPilot test event', from: { id: 1, is_bot: false, first_name: 'LaylaFlow Test' }, test: true },
          }
          : { id: `test_${unique}`, type: eventType, test: true, event_id: unique, data: { message: 'LaylaFlow webhook test event' } }
  const body = JSON.stringify(payload)
  const headers = new Headers({ 'content-type': 'application/json', 'user-agent': 'LaylaFlow-Webhook-Test/1.0' })

  if (provider === 'stripe') {
    const signature = crypto.createHmac('sha256', secret).update(`${now}.${body}`).digest('hex')
    headers.set('stripe-signature', `t=${now},v1=${signature}`)
  } else if (provider === 'github') {
    const signature = crypto.createHmac('sha256', secret).update(body).digest('hex')
    headers.set('x-hub-signature-256', `sha256=${signature}`)
    headers.set('x-github-event', eventType)
    headers.set('x-github-delivery', unique)
  } else if (provider === 'shopify') {
    const signature = crypto.createHmac('sha256', secret).update(body).digest('base64')
    headers.set('x-shopify-hmac-sha256', signature)
    headers.set('x-shopify-topic', eventType)
    headers.set('x-shopify-webhook-id', unique)
  } else if (provider === 'telegram') {
    headers.set('x-telegram-bot-api-secret-token', secret)
  } else {
    const timestamp = String(now)
    const signature = crypto.createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')
    headers.set('x-webhook-timestamp', timestamp)
    headers.set('x-webhook-signature', signature)
  }

  return { body, headers }
}

const handlers = createHandlers({
  async POST(_req, ctx, params) {
    const denial = requireOrgRole(ctx, ['owner', 'admin'])
    if (denial) return denial

    const webhook = await verifyOrgAccess(TABLES.webhooks, params.id, ctx.orgId)
    if (!webhook) return notFound('Webhook not found')

    const provider = String(webhook.signature_type || webhook.integration_id || 'hmac_sha256') as Provider
    if (!['hmac_sha256', 'stripe', 'github', 'shopify', 'telegram'].includes(provider)) {
      return badRequest('Unsupported webhook provider')
    }
    if (webhook.is_active !== true) return badRequest('Activate this webhook endpoint before sending a test event')

    const eventTypes = Array.isArray(webhook.event_types)
      ? webhook.event_types.filter((value): value is string => typeof value === 'string' && value.length > 0)
      : []
    const eventType = eventTypes[0] || (provider === 'stripe'
      ? 'payment_intent.succeeded'
      : provider === 'github'
        ? 'push'
        : provider === 'shopify'
          ? 'orders/create'
          : provider === 'telegram'
            ? 'message'
            : 'laylaflow.test')

    const { data: secretRow, error: secretError } = await supabaseAdmin
      .from(TABLES.webhooks)
      .select('secret, secret_encrypted')
      .eq('id', params.id)
      .eq('project_id', String(webhook.project_id))
      .maybeSingle()
    if (secretError || !secretRow) {
      logger.error({ secretError, webhookId: params.id }, 'Unable to load webhook test signing secret')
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

    const { body, headers } = buildTestDelivery(provider, eventType, secret)
    const result = await handleIncomingWebhook(String(webhook.path), body, headers)
    logger.info({
      webhookId: params.id,
      provider,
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
      provider,
      eventType,
      recordedInDeliveryHistory: result.success && Boolean(result.executionId),
    })
  },
})

export const { POST } = handlers
