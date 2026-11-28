import { describe, expect, test } from 'bun:test'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { buildTestDelivery, type WebhookTestProvider } from '@/app/api/v1/webhooks/[id]/test-event/route'
import {
  verifyBigCommerceWebhookSignature,
  verifyCalendlyWebhookSignature,
  verifyGitHubWebhookSignature,
  verifyIntercomWebhookSignature,
  verifyKlaviyoWebhookSignature,
  verifyMailchimpWebhookSignature,
  verifyRazorpayWebhookSignature,
  verifyShopifyWebhookSignature,
  verifyStripeWebhookSignature,
  verifyTelegramWebhookSecretToken,
  verifyTwilioWebhookSignature,
  verifyTwilioWebhookSignatureWithBody,
  verifyTypeformWebhookSignature,
  verifyWebflowWebhookSignature,
  verifyLaylaFlowTimestampedHmac,
} from '@/services/webhook-signatures'
import { resolveWebhookEventType } from '@/services/webhook-event-type'

const root = process.cwd()
const read = (relative: string) => fs.readFileSync(path.join(root, relative), 'utf8')
const testSecret = 'laylaflow-provider-test-secret'
const hmac = (secret: string, value: string, digest: 'hex' | 'base64' = 'hex', algorithm: 'sha256' | 'sha1' = 'sha256') => crypto.createHmac(algorithm, secret).update(value).digest(digest)

describe('provider-specific webhook test events', () => {
  test('test-event API is owner/admin scoped and resolves endpoint access before reading its secret', () => {
    const route = read('src/app/api/v1/webhooks/[id]/test-event/route.ts')
    expect(route).toContain("requireOrgRole(ctx, ['owner', 'admin'])")
    expect(route).toContain("verifyOrgAccess(TABLES.webhooks, params.id, ctx.orgId)")
    expect(route).toContain(".eq('project_id', String(webhook.project_id))")
    expect(route).toContain(".select('secret, secret_encrypted')")
    expect(route).toContain('decryptCredentialAsync')
  })

  test('all supported ingress providers produce signatures accepted by their production verifiers', () => {
    const cases: Array<{ provider: WebhookTestProvider; event: string; verify: (body: string, headers: Headers, path: string) => boolean }> = [
      { provider: 'hmac_sha256', event: 'laylaflow.test', verify: (body, h) => verifyLaylaFlowTimestampedHmac(testSecret, body, h.get('x-webhook-signature'), h.get('x-webhook-timestamp')) },
      { provider: 'stripe', event: 'payment_intent.succeeded', verify: (body, h) => verifyStripeWebhookSignature(testSecret, body, h.get('stripe-signature')) },
      { provider: 'github', event: 'push', verify: (body, h) => verifyGitHubWebhookSignature(testSecret, body, h.get('x-hub-signature-256')) },
      { provider: 'shopify', event: 'orders/create', verify: (body, h) => verifyShopifyWebhookSignature(testSecret, body, h.get('x-shopify-hmac-sha256')) },
      { provider: 'telegram', event: 'message', verify: (_body, h) => verifyTelegramWebhookSecretToken(testSecret, h.get('x-telegram-bot-api-secret-token')) },
      { provider: 'calendly', event: 'invitee.created', verify: (body, h) => verifyCalendlyWebhookSignature(testSecret, body, h.get('calendly-webhook-signature')) },
      { provider: 'typeform', event: 'form_response', verify: (body, h) => verifyTypeformWebhookSignature(testSecret, body, h.get('typeform-signature')) },
      { provider: 'twilio', event: 'message.received', verify: (body, h, path) => verifyTwilioWebhookSignature(testSecret, 'https://laylaflow.test/api/webhooks/' + path, new URLSearchParams(body), h.get('x-twilio-signature')) },
      { provider: 'razorpay', event: 'payment.captured', verify: (body, h) => verifyRazorpayWebhookSignature(testSecret, body, h.get('x-razorpay-signature')) },
      { provider: 'bigcommerce', event: 'store/order/created', verify: (body, h) => verifyBigCommerceWebhookSignature(testSecret, body, h.get('webhook-id'), h.get('webhook-timestamp'), h.get('webhook-signature')) },
      { provider: 'mailchimp', event: 'subscribe', verify: (body, h) => verifyMailchimpWebhookSignature(testSecret, body, h.get('x-mailchimp-signature')) },
      { provider: 'klaviyo', event: 'event:klaviyo.test_event', verify: (body, h) => verifyKlaviyoWebhookSignature(testSecret, body, h.get('klaviyo-signature'), h.get('klaviyo-timestamp')) },
      { provider: 'intercom', event: 'conversation.created', verify: (body, h) => verifyIntercomWebhookSignature(testSecret, body, h.get('x-hub-signature')) },
      { provider: 'webflow', event: 'form_submission', verify: (body, h) => verifyWebflowWebhookSignature(testSecret, body, h.get('x-webflow-signature'), h.get('x-webflow-timestamp')) },
    ]

    expect(cases).toHaveLength(14)
    for (const item of cases) {
      const path = 'provider-test-' + item.provider
      const { body, headers } = buildTestDelivery(item.provider, item.event, testSecret, path)
      expect(item.verify(body, headers, path)).toBe(true)
    }
  })

  test('Mailchimp callback URL validation responds to GET without executing workflows', () => {
    const route = read('src/app/api/webhooks/route.ts')
    expect(route).toContain('export async function GET(req: NextRequest)')
    expect(route).toContain(".eq('path', path)")
    expect(route).toContain(".eq('is_active', true)")
    expect(route).toContain("signatureType !== 'mailchimp'")
    expect(route).toContain("new NextResponse('OK'")
  })

  test('public ingress reconstructs the externally visible URL including the original query string', () => {
    const route = read('src/app/api/webhooks/route.ts')
    expect(route).toContain("req.headers.get('x-forwarded-proto')")
    expect(route).toContain("req.headers.get('host')")
    expect(route).toContain('incoming.pathname')
    expect(route).toContain('incoming.search')
    expect(route).toContain('getExternalRequestUrl(req)')
  })

  test('test-event API does not advertise providers without a production ingress verifier', () => {
    const route = read('src/app/api/v1/webhooks/[id]/test-event/route.ts')
    const handler = read('src/services/webhook-handler.ts')
    expect(route).toContain('SUPPORTED_TEST_PROVIDERS')
    expect(handler).toContain("signatureType === 'webflow'")
    expect(handler).toContain("signatureType === 'paypal'")
    expect(route).not.toContain("'paypal'") // PayPal's official simulator mock webhook ID cannot pass postback signature verification.
  })

  test('Calendly test deliveries use the native event envelope and signed invitee URI', () => {
    const { body, headers } = buildTestDelivery('calendly', 'invitee.created', testSecret, 'calendly-test')
    const payload = JSON.parse(body)
    expect(payload.event).toBe('invitee.created')
    expect(payload.type).toBeUndefined()
    expect(payload.payload.uri).toContain('/invitees/')
    expect(resolveWebhookEventType('calendly', payload, headers)).toBe('invitee.created')
    expect(verifyCalendlyWebhookSignature(testSecret, body, headers.get('calendly-webhook-signature'))).toBe(true)
  })

  test('Razorpay test deliveries use the native event envelope and signed event field', () => {
    const { body, headers } = buildTestDelivery('razorpay', 'payment.captured', testSecret, 'razorpay-test')
    const payload = JSON.parse(body)
    expect(payload.entity).toBe('event')
    expect(payload.event).toBe('payment.captured')
    expect(payload.type).toBeUndefined()
    expect(resolveWebhookEventType('razorpay', payload, headers)).toBe('payment.captured')
    expect(verifyRazorpayWebhookSignature(testSecret, body, headers.get('x-razorpay-signature'))).toBe(true)
  })

  test('Typeform signatures require the documented sha256-prefixed Base64 digest', () => {
    const body = JSON.stringify({ event_id: 'response-123', event_type: 'form_response', form_response: { token: 'token-123' } })
    const digest = hmac(testSecret, body, 'base64')
    expect(verifyTypeformWebhookSignature(testSecret, body, 'sha256=' + digest)).toBe(true)
    expect(verifyTypeformWebhookSignature(testSecret, body, digest)).toBe(false)
    expect(verifyTypeformWebhookSignature(testSecret, body, 'sha256=' + hmac(testSecret, body, 'hex'))).toBe(false)
    expect(verifyTypeformWebhookSignature(testSecret, body + ' ', 'sha256=' + digest)).toBe(false)
  })

  test('Typeform test deliveries use the native event_type and signature header', () => {
    const { body, headers } = buildTestDelivery('typeform', 'form_response', testSecret, 'typeform-test')
    const payload = JSON.parse(body)
    expect(payload.event_type).toBe('form_response')
    expect(payload.event_id).toBeTruthy()
    expect(headers.get('typeform-signature')).toMatch(/^sha256=/)
    expect(verifyTypeformWebhookSignature(testSecret, body, headers.get('typeform-signature'))).toBe(true)
  })

  test('BigCommerce test payload uses the native scope and callback envelope', () => {
    const { body } = buildTestDelivery('bigcommerce', 'store/order/created', testSecret, 'bigcommerce-test')
    const payload = JSON.parse(body)
    expect(payload.scope).toBe('store/order/created')
    expect(payload.store_id).toBe('123456')
    expect(payload.producer).toBe('stores/laylaflowtest')
    expect(payload.created_at).toEqual(expect.any(Number))
    expect(payload.hash).toMatch(/^[a-f0-9]{40}$/)
    expect(payload.data).toEqual({ id: 1, type: 'order' })
    expect(payload.type).toBeUndefined()
    expect(payload.event_type).toBeUndefined()
  })

  test('BigCommerce uses Standard Webhooks ID, timestamp, raw-body signature and replay window', () => {
    const messageId = 'msg_bigcommerce_123'
    const timestamp = String(Math.floor(Date.now() / 1000))
    const body = JSON.stringify({ scope: 'store/order/created', store_id: '123', data: { type: 'order', id: 42 } })
    const signature = 'v1,' + hmac(testSecret, messageId + '.' + timestamp + '.' + body, 'base64')
    expect(verifyBigCommerceWebhookSignature(testSecret, body, messageId, timestamp, signature)).toBe(true)
    expect(verifyBigCommerceWebhookSignature(testSecret, body + ' ', messageId, timestamp, signature)).toBe(false)
    expect(verifyBigCommerceWebhookSignature(testSecret, body, 'forged-message-id', timestamp, signature)).toBe(false)
    expect(verifyBigCommerceWebhookSignature(testSecret, body, messageId, String(Number(timestamp) - 301), signature)).toBe(false)
    expect(verifyBigCommerceWebhookSignature(testSecret, body, messageId, 'not-a-timestamp', signature)).toBe(false)
    expect(verifyBigCommerceWebhookSignature(testSecret, body, messageId, timestamp, 'v2,' + signature.split(',')[1])).toBe(false)
  })

  test('BigCommerce test deliveries use native Standard Webhooks headers', () => {
    const { body, headers } = buildTestDelivery('bigcommerce', 'store/order/created', testSecret, 'bigcommerce-test')
    expect(headers.get('webhook-id')).toMatch(/^msg_/)
    expect(headers.get('webhook-timestamp')).toMatch(/^\d+$/)
    expect(headers.get('webhook-signature')).toMatch(/^v1,/)
    expect(verifyBigCommerceWebhookSignature(testSecret, body, headers.get('webhook-id'), headers.get('webhook-timestamp'), headers.get('webhook-signature'))).toBe(true)
    expect(headers.has('x-bc-webhook-signature')).toBe(false)
  })

  test('Webflow signatures bind millisecond timestamps and the raw body', () => {
    const timestamp = String(Date.now())
    const body = JSON.stringify({ triggerType: 'form_submission', payload: { id: 'submission-123' } })
    const signature = hmac(testSecret, `${timestamp}:${body}`)
    expect(verifyWebflowWebhookSignature(testSecret, body, signature, timestamp)).toBe(true)
    expect(verifyWebflowWebhookSignature(testSecret, body + ' ', signature, timestamp)).toBe(false)
    expect(verifyWebflowWebhookSignature(testSecret, body, signature, String(Date.now() - 301000))).toBe(false)
    expect(verifyWebflowWebhookSignature(testSecret, body, signature, 'not-a-timestamp')).toBe(false)
  })

  test('Intercom verifies the SHA-1 X-Hub-Signature header and rejects SHA-256 aliases', () => {
    const body = JSON.stringify({ type: 'notification_event', id: 'notif-123', topic: 'user.created' })
    const signature = `sha1=${hmac(testSecret, body, 'hex', 'sha1')}`
    expect(verifyIntercomWebhookSignature(testSecret, body, signature)).toBe(true)
    expect(verifyIntercomWebhookSignature(testSecret, body + ' ', signature)).toBe(false)
    expect(verifyIntercomWebhookSignature(testSecret, body, `sha256=${hmac(testSecret, body)}`)).toBe(false)
  })

  test('Klaviyo signatures bind the exact timestamp header to the raw JSON body', () => {
    const timestamp = new Date().toUTCString()
    const body = JSON.stringify({
      data: [{ external_id: 'event-1', topic: 'event:klaviyo.email_delivered', payload: { data: { type: 'event', id: 'event-1' } } }],
      meta: { klaviyo_webhook_id: 'webhook-1' },
    })
    const signature = hmac(testSecret, body + timestamp)
    expect(verifyKlaviyoWebhookSignature(testSecret, body, signature, timestamp)).toBe(true)
    expect(verifyKlaviyoWebhookSignature(testSecret, body + ' ', signature, timestamp)).toBe(false)
    expect(verifyKlaviyoWebhookSignature(testSecret, body, signature, new Date(Date.now() - 301000).toUTCString())).toBe(false)
    expect(verifyKlaviyoWebhookSignature(testSecret, body, signature, null)).toBe(false)
  })

  test('Mailchimp signatures bind the timestamp to the untouched request body', () => {
    const now = Math.floor(Date.now() / 1000)
    const body = 'type=subscribe&fired_at=2026-11-23T10%3A00%3A00Z&data%5Bid%5D=abc123'
    const signature = `t=${now},v1=${hmac(testSecret, `${now}.${body}`)}`
    expect(verifyMailchimpWebhookSignature(testSecret, body, signature)).toBe(true)
    expect(verifyMailchimpWebhookSignature(testSecret, body + '&tampered=1', signature)).toBe(false)
    expect(verifyMailchimpWebhookSignature(testSecret, body, signature, (now - 301) * 1000)).toBe(false)
    expect(verifyMailchimpWebhookSignature(testSecret, body, `t=${now},v1=not-a-signature`)).toBe(false)
  })

  test('Mailchimp test deliveries use the native form content type and timestamped signature', () => {
    const { body, headers } = buildTestDelivery('mailchimp', 'subscribe', testSecret, 'mailchimp-test')
    expect(headers.get('content-type')).toBe('application/x-www-form-urlencoded')
    expect(new URLSearchParams(body).get('type')).toBe('subscribe')
    expect(new URLSearchParams(body).get('data[id]')).toBeTruthy()
    expect(verifyMailchimpWebhookSignature(testSecret, body, headers.get('x-mailchimp-signature'))).toBe(true)
  })

  test('Twilio form signatures match SDK handling of repeated parameter values', () => {
    const url = 'https://laylaflow.test/api/webhooks/twilio-hook?tenant=a%2Fb'
    const params = new URLSearchParams('Body=hello+world&From=%2B15551234567&Tag=zeta&Tag=alpha&Tag=alpha&MessageSid=SM123&To=%2B15557654321')
    const sdkEquivalentParams = new URLSearchParams('Body=hello+world&From=%2B15551234567&Tag=alpha&Tag=zeta&MessageSid=SM123&To=%2B15557654321')
    const grouped = new Map<string, Set<string>>()
    for (const [key, value] of params.entries()) {
      const values = grouped.get(key) || new Set<string>()
      values.add(value)
      grouped.set(key, values)
    }
    const signed = url + Array.from(grouped.keys())
      .sort((a, b) => a < b ? -1 : a > b ? 1 : 0)
      .map((key) => key + Array.from(grouped.get(key) || []).sort().join(key))
      .join('')
    const signature = hmac(testSecret, signed, 'base64', 'sha1')
    expect(verifyTwilioWebhookSignature(testSecret, url, params, signature)).toBe(true)
    expect(verifyTwilioWebhookSignature(testSecret, url, sdkEquivalentParams, signature)).toBe(true)

    const commaJoinedSignature = hmac(testSecret, url + Array.from(new Set(Array.from(params.keys()))).sort().map((key) => key + Array.from(params.getAll(key)).join(',')).join(''), 'base64', 'sha1')
    expect(verifyTwilioWebhookSignature(testSecret, url, params, commaJoinedSignature)).toBe(false)
    expect(verifyTwilioWebhookSignature(testSecret, url + '&changed=1', params, signature)).toBe(false)
  })

  test('Twilio JSON signatures require a matching bodySHA256 query parameter', () => {
    const body = JSON.stringify({ event: 'message.received', id: 'SM123' })
    const bodyHash = crypto.createHash('sha256').update(body).digest('hex')
    const url = `https://laylaflow.test/api/webhooks/twilio-hook?bodySHA256=${bodyHash}`
    const signature = hmac(testSecret, url, 'base64', 'sha1')
    expect(verifyTwilioWebhookSignatureWithBody(testSecret, url, body, signature)).toBe(true)
    expect(verifyTwilioWebhookSignatureWithBody(testSecret, url, body + ' ', signature)).toBe(false)
  })

  test('provider event payloads expose the canonical event names consumed by ingress filtering', () => {
    const githubHeaders = new Headers({ 'x-github-event': 'push' })
    const shopifyHeaders = new Headers({ 'x-shopify-topic': 'orders/create' })
    const bigCommerceHeaders = new Headers({ 'webhook-id': 'msg-1', 'webhook-timestamp': String(Math.floor(Date.now() / 1000)), 'webhook-signature': 'forged' })
    expect(resolveWebhookEventType('stripe', { type: 'invoice.created' }, new Headers())).toBe('invoice.created')
    expect(resolveWebhookEventType('telegram', { update_id: 10, callback_query: {} }, new Headers())).toBe('callback_query')
    expect(resolveWebhookEventType('bigcommerce', { scope: 'store/order/created' }, bigCommerceHeaders)).toBe('store/order/created')
    expect(resolveWebhookEventType('bigcommerce', {}, bigCommerceHeaders)).toBeNull()
    expect(resolveWebhookEventType('github', {}, githubHeaders)).toBe('push')
    expect(resolveWebhookEventType('shopify', {}, shopifyHeaders)).toBe('orders/create')
    expect(resolveWebhookEventType('webflow', { triggerType: 'form_submission' }, new Headers())).toBe('form_submission')
    expect(resolveWebhookEventType('intercom', { type: 'notification_event', topic: 'user.created' }, new Headers())).toBe('user.created')
    expect(resolveWebhookEventType('calendly', { event: 'invitee.created' }, new Headers())).toBe('invitee.created')
    expect(resolveWebhookEventType('typeform', { form_response: {} }, new Headers())).toBe('form_response')
    expect(resolveWebhookEventType('twilio', { type: 'message.received' }, new Headers())).toBe('message.received')
    expect(resolveWebhookEventType('twilio', { MessageStatus: 'delivered', MessageSid: 'SM123' }, new Headers())).toBe('message.delivered')
    expect(resolveWebhookEventType('twilio', { CallStatus: 'completed', CallSid: 'CA123' }, new Headers())).toBe('call.completed')
    expect(resolveWebhookEventType('twilio', { EventType: 'message.received' }, new Headers())).toBe('message.received')
    expect(resolveWebhookEventType('twilio', { MessageSid: 'SM123', Body: 'hello', From: '+15551234567' }, new Headers())).toBe('message.received')
    expect(resolveWebhookEventType('twilio', { CallSid: 'CA123', Direction: 'inbound' }, new Headers())).toBe('call.incoming')
    expect(resolveWebhookEventType('razorpay', { entity: 'event', event: 'payment.captured' }, new Headers())).toBe('payment.captured')
    expect(resolveWebhookEventType('razorpay', { entity: 'event', type: 'event', event: 'payment.failed' }, new Headers())).toBe('payment.failed')
    expect(resolveWebhookEventType('mailchimp', { type: 'subscribe' }, new Headers())).toBe('subscribe')
    expect(resolveWebhookEventType('klaviyo', { data: [{ topic: 'event:klaviyo.email_delivered' }] }, new Headers())).toBe('event:klaviyo.email_delivered')
    expect(resolveWebhookEventType('klaviyo', { data: [{ topic: 'event:klaviyo.email_delivered' }, { topic: 'event:klaviyo.opened_email' }] }, new Headers())).toBeNull()
    expect(resolveWebhookEventType('intercom', { type: 'conversation.created' }, new Headers())).toBe('conversation.created')
    expect(resolveWebhookEventType('webflow', { type: 'form_submission' }, new Headers())).toBe('form_submission')
    expect(resolveWebhookEventType('hmac_sha256', { type: 'customer.updated' }, new Headers())).toBe('customer.updated')
  })

  test('test delivery enters the real production handler and returns its execution outcome', () => {
    const route = read('src/app/api/v1/webhooks/[id]/test-event/route.ts')
    expect(route).toContain("import { handleIncomingWebhook } from '@/services/webhook-handler'")
    expect(route).toContain('handleIncomingWebhook(String(webhook.path), body, headers, requestUrl)')
    expect(route).toContain('executionId: result.executionId || null')
    expect(route).toContain('recordedInDeliveryHistory: result.success && Boolean(result.executionId)')
  })

  test('real ingress verifies signatures before applying locally authenticated event allowlists', () => {
    const handler = read('src/services/webhook-handler.ts')
    const verifiedAt = handler.indexOf('if (!isValid)')
    const allowlistAt = handler.indexOf('filtersEvents && locallyAuthenticatedEventType')
    expect(verifiedAt).toBeGreaterThan(-1)
    expect(allowlistAt).toBeGreaterThan(verifiedAt)
    expect(handler).toContain("signatureType !== 'github' && signatureType !== 'shopify'")
    const eventResolver = read('src/services/webhook-event-type.ts')
    expect(eventResolver).toContain('BigCommerce\'s event-type header is also outside the signed body')
    expect(eventResolver).toContain('body.scope, body.event_type, body.type')
    expect(handler).toContain('Provider event ignored by configured event filter')
  })

  test('workspace sends test events and renders status, execution IDs, and delivery-history confirmation', () => {
    const ui = read('src/components/webhooks/webhooks-page.tsx')
    expect(ui).toContain('Send test event')
    expect(ui).toContain('/test-event')
    expect(ui).toContain('Last test event')
    expect(ui).toContain('HTTP {testResultByWebhook[webhook.id].statusCode}')
    expect(ui).toContain('Execution: {testResultByWebhook[webhook.id].executionId}')
    expect(ui).toContain('Accepted test event is recorded in the delivery history below.')
    expect(ui).toContain('await loadDeliveries(webhook.id)')
  })

  test('accepted test events use the existing webhook delivery ledger and normal history API', () => {
    const handler = read('src/services/webhook-handler.ts')
    const history = read('src/app/api/v1/webhooks/[id]/deliveries/route.ts')
    expect(handler).toContain("rpc('reserve_webhook_delivery'")
    expect(handler).toContain("rpc('finish_webhook_delivery'")
    expect(history).toContain(".from('webhook_deliveries')")
    expect(history).toContain(".eq('webhook_id', webhookId)")
  })
})
