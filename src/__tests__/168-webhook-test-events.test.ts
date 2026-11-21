import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { resolveWebhookEventType } from '@/services/webhook-event-type'

const root = process.cwd()
const read = (relative: string) => fs.readFileSync(path.join(root, relative), 'utf8')

describe('provider-specific webhook test events', () => {
  test('test-event API is owner/admin scoped and resolves endpoint access before reading its secret', () => {
    const route = read('src/app/api/v1/webhooks/[id]/test-event/route.ts')
    expect(route).toContain("requireOrgRole(ctx, ['owner', 'admin'])")
    expect(route).toContain("verifyOrgAccess(TABLES.webhooks, params.id, ctx.orgId)")
    expect(route).toContain(".eq('project_id', String(webhook.project_id))")
    expect(route).toContain(".select('secret, secret_encrypted')")
    expect(route).toContain('decryptCredentialAsync')
  })

  test('provider test payloads are signed with the exact native verification headers', () => {
    const route = read('src/app/api/v1/webhooks/[id]/test-event/route.ts')
    for (const marker of [
      "headers.set('stripe-signature'",
      "headers.set('x-hub-signature-256'",
      "headers.set('x-shopify-hmac-sha256'",
      "headers.set('x-telegram-bot-api-secret-token'",
      "headers.set('x-webhook-timestamp'",
      "headers.set('x-webhook-signature'",
    ]) expect(route).toContain(marker)
    expect(route).toContain("[eventType]: eventType === 'callback_query'")
  })

  test('test delivery enters the real production handler and returns its execution outcome', () => {
    const route = read('src/app/api/v1/webhooks/[id]/test-event/route.ts')
    expect(route).toContain("import { handleIncomingWebhook } from '@/services/webhook-handler'")
    expect(route).toContain('handleIncomingWebhook(String(webhook.path), body, headers)')
    expect(route).toContain('executionId: result.executionId || null')
    expect(route).toContain('recordedInDeliveryHistory: result.success && Boolean(result.executionId)')
  })

  test('authenticated payload event types are resolved for Stripe, Telegram, and generic HMAC filters', () => {
    expect(resolveWebhookEventType('stripe', { type: 'invoice.created' }, new Headers())).toBe('invoice.created')
    expect(resolveWebhookEventType('telegram', { update_id: 10, callback_query: {} }, new Headers())).toBe('callback_query')
    expect(resolveWebhookEventType('hmac_sha256', { type: 'customer.updated' }, new Headers())).toBe('customer.updated')
  })

  test('real ingress verifies signatures before applying locally authenticated event allowlists', () => {
    const handler = read('src/services/webhook-handler.ts')
    const verifiedAt = handler.indexOf("if (!isValid)")
    const allowlistAt = handler.indexOf('eventTypes.length > 0 && locallyAuthenticatedEventType')
    expect(verifiedAt).toBeGreaterThan(-1)
    expect(allowlistAt).toBeGreaterThan(verifiedAt)
    expect(handler).toContain("signatureType !== 'github' && signatureType !== 'shopify'")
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
