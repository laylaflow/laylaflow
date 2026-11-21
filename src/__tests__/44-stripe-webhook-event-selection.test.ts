import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = process.cwd()

describe('Stripe webhook event selection during setup', () => {
  test('Stripe endpoint creation exposes the event filter input', () => {
    const ui = fs.readFileSync(path.join(ROOT, 'src/components/webhooks/webhooks-page.tsx'), 'utf8')
    expect(ui).toContain("{provider !== 'generic' && provider !== 'telegram' && <>")
    expect(ui).toContain("placeholder={provider === 'stripe' ? 'payment_intent.succeeded, checkout.session.completed'")
    expect(ui).toContain('eventTypes: eventTypesInput.split')
    expect(ui).toContain("provider === 'stripe' && !stripeCredentialId")
  })

  test('Stripe event filters are sent with the endpoint registration request', () => {
    const route = fs.readFileSync(path.join(ROOT, 'src/app/api/v1/webhooks/route.ts'), 'utf8')
    const service = fs.readFileSync(path.join(ROOT, 'src/services/stripe-webhook-endpoints.ts'), 'utf8')
    expect(route).toContain('const normalizedEventTypes = [...new Set(eventTypes)]')
    expect(route).toContain('createStripeWebhookEndpoint(apiKey, endpointUrl, normalizedEventTypes)')
    expect(route).toContain('event_types: persistedEventTypes')
    expect(service).toContain("params.append('enabled_events[]', eventType)")
    expect(service).toContain("eventTypes.length ? eventTypes : ['*']")
  })
})
