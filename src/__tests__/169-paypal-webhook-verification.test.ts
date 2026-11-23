import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { verifyPayPalWebhookDelivery } from '@/services/paypal-webhook-verification'
import { resolveWebhookEventType } from '@/services/webhook-event-type'

const read = (relative: string) => fs.readFileSync(path.join(process.cwd(), relative), 'utf8')

describe('PayPal managed webhook verification', () => {
  test('rejects incomplete transmission headers without making an outbound request', async () => {
    const accepted = await verifyPayPalWebhookDelivery({
      body: JSON.stringify({ id: 'WH-EVENT-123', event_type: 'PAYMENT.CAPTURE.COMPLETED' }),
      headers: new Headers(),
      webhookId: 'WH-LOCAL-123',
      credentialData: {},
    })
    expect(accepted).toBe(false)
  })

  test('rejects untrusted certificate URLs before contacting PayPal', async () => {
    const headers = new Headers({
      'paypal-transmission-id': 'transmission-123',
      'paypal-transmission-time': new Date().toISOString(),
      'paypal-cert-url': 'https://attacker.example/cert.pem',
      'paypal-auth-algo': 'SHA256withRSA',
      'paypal-transmission-sig': 'ZmFrZQ==',
    })
    const accepted = await verifyPayPalWebhookDelivery({
      body: JSON.stringify({ id: 'WH-EVENT-123', event_type: 'PAYMENT.CAPTURE.COMPLETED' }),
      headers,
      webhookId: 'WH-LOCAL-123',
      credentialData: {},
    })
    expect(accepted).toBe(false)
  })

  test('normalizes PayPal event types from the signed event_type body field', () => {
    expect(resolveWebhookEventType('paypal', {
      id: 'WH-EVENT-123',
      event_type: 'PAYMENT.CAPTURE.COMPLETED',
    }, new Headers())).toBe('PAYMENT.CAPTURE.COMPLETED')
  })

  test('keeps PayPal verification metadata and credentials server-side', () => {
    const migration = read('supabase/migrations/0152_paypal_managed_webhooks.sql')
    const createRoute = read('src/app/api/v1/webhooks/route.ts')
    const handler = read('src/services/webhook-handler.ts')
    const verification = read('src/services/paypal-webhook-verification.ts')
    const workspace = read('src/components/webhooks/webhooks-page.tsx')
    expect(migration).toContain('paypal_webhook_id')
    expect(migration).toContain('paypal_credential_id')
    expect(createRoute).toContain('registerWebhook({')
    expect(createRoute).toContain('paypal_webhook_id: paypalWebhookId')
    expect(handler).toContain('verifyPayPalWebhookDelivery')
    expect(handler).toContain("`paypal:${payloadRecord.id.trim()}`")
    expect(verification).toContain('/v1/notifications/verify-webhook-signature')
    expect(verification).toContain('verification_status') 
    expect(verification).toContain('allowedHosts')
    expect(workspace).toContain('PayPal app credential')
    expect(workspace).toContain("provider === 'paypal'")
  })
})
