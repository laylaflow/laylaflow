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

  test('accepts only the PayPal API verification SUCCESS response', async () => {
    const originalFetch = globalThis.fetch
    const requests: Array<{ url: string; init?: RequestInit }> = []
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push({ url: String(input), init })
      if (requests.length === 1) {
        return new Response(JSON.stringify({ access_token: 'sandbox-access-token', expires_in: 300, scope: 'https://uri.paypal.com/services/applications/webhooks https://uri.paypal.com/services/applications/verify-webhook-signature' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      return new Response(JSON.stringify({ verification_status: 'SUCCESS' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }) as typeof fetch
    try {
      const headers = new Headers({
        'paypal-transmission-id': 'transmission-123',
        'paypal-transmission-time': new Date().toISOString(),
        'paypal-cert-url': 'https://api-m.sandbox.paypal.com/v1/notifications/certs/CERT-123',
        'paypal-auth-algo': 'SHA256withRSA',
        'paypal-transmission-sig': 'c2lnbmF0dXJl',
      })
      const event = { id: 'WH-EVENT-123', event_type: 'PAYMENT.CAPTURE.COMPLETED' }
      const accepted = await verifyPayPalWebhookDelivery({
        body: JSON.stringify(event),
        headers,
        webhookId: 'WH-LOCAL-123',
        credentialData: { clientId: 'sandbox-client', clientSecret: 'sandbox-secret', sandbox: true },
      })
      expect(accepted).toBe(true)
      expect(requests).toHaveLength(2)
      expect(requests[0].url).toBe('https://api-m.sandbox.paypal.com/v1/oauth2/token')
      expect(requests[1].url).toBe('https://api-m.sandbox.paypal.com/v1/notifications/verify-webhook-signature')
      const verificationBody = JSON.parse(String(requests[1].init?.body))
      expect(verificationBody.webhook_id).toBe('WH-LOCAL-123')
      expect(verificationBody.webhook_event).toEqual(event)
      expect(verificationBody.transmission_id).toBe('transmission-123')
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  test('normalizes PayPal event types from the signed event_type body field', () => {
    expect(resolveWebhookEventType('paypal', {
      id: 'WH-EVENT-123',
      event_type: 'PAYMENT.CAPTURE.COMPLETED',
    }, new Headers())).toBe('PAYMENT.CAPTURE.COMPLETED')
  })

  test('keeps PayPal verification metadata and credentials server-side', () => {
    const migration = read('supabase/migrations/0152_paypal_managed_webhooks.sql')
    const environmentMigration = read('supabase/migrations/0153_paypal_webhook_environment.sql')
    const createRoute = read('src/app/api/v1/webhooks/route.ts')
    const handler = read('src/services/webhook-handler.ts')
    const verification = read('src/services/paypal-webhook-verification.ts')
    const workspace = read('src/components/webhooks/webhooks-page.tsx')
    expect(migration).toContain('paypal_webhook_id')
    expect(migration).toContain('paypal_credential_id')
    expect(environmentMigration).toContain('paypal_sandbox')
    expect(createRoute).toContain('registerWebhook({')
    expect(createRoute).toContain('paypal_webhook_id: paypalWebhookId')
    expect(createRoute).toContain("paypalEnvironment === 'sandbox'")
    expect(handler).toContain('sandbox: webhook.paypal_sandbox === true')
    expect(handler).toContain('verifyPayPalWebhookDelivery')
    expect(handler).toContain("`paypal:${payloadRecord.id.trim()}`")
    expect(verification).toContain('/v1/notifications/verify-webhook-signature')
    expect(verification).toContain('verification_status') 
    expect(verification).toContain('allowedHosts')
    expect(workspace).toContain('PayPal app credential')
    expect(workspace).toContain('PayPal environment')
    expect(workspace).toContain("provider === 'paypal'")
  })
})
