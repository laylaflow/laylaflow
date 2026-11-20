import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = process.cwd()

describe('Stripe-managed webhook lifecycle', () => {
  test('Stripe endpoint registration uses saved project credentials and stores remote identifiers', () => {
    const route = fs.readFileSync(path.join(ROOT, 'src/app/api/v1/webhooks/route.ts'), 'utf8')
    expect(route).toContain("eq('integration_id', 'stripe')")
    expect(route).toContain('decryptCredentialAsync')
    expect(route).toContain('createStripeWebhookEndpoint')
    expect(route).toContain('stripe_endpoint_id: stripeEndpointId')
    expect(route).toContain('stripe_credential_id: stripeCredentialIdToStore')
    expect(route).toContain('NEXT_PUBLIC_APP_URL')
    expect(route).toContain('Failed to roll back Stripe endpoint')
  })

  test('Stripe API service registers enabled events and removes endpoints', () => {
    const service = fs.readFileSync(path.join(ROOT, 'src/services/stripe-webhook-endpoints.ts'), 'utf8')
    expect(service).toContain("POST', 'webhook_endpoints'")
    expect(service).toContain("params.append('enabled_events[]'")
    expect(service).toContain("DELETE', `webhook_endpoints/")
    expect(service).toContain("Stripe API request failed (404)")
  })

  test('deleting a FlowPilot Stripe trigger removes the remote endpoint first', () => {
    const route = fs.readFileSync(path.join(ROOT, 'src/app/api/v1/webhooks/[id]/route.ts'), 'utf8')
    expect(route).toContain('deleteStripeWebhookEndpoint')
    expect(route).toContain('Stripe could not remove the remote endpoint')
  })

  test('workspace requires a saved Stripe API credential for automatic registration', () => {
    const ui = fs.readFileSync(path.join(ROOT, 'src/components/webhooks/webhooks-page.tsx'), 'utf8')
    expect(ui).toContain('Stripe API credential')
    expect(ui).toContain('stripeCredentialId')
    expect(ui).toContain('registered this endpoint in your Stripe account')
    expect(ui).toContain("row.integration_id === 'stripe'")
  })

  test('migration records remote endpoint and credential references', () => {
    const migration = fs.readFileSync(path.join(ROOT, 'supabase/migrations/0128_stripe_managed_webhook_endpoints.sql'), 'utf8')
    expect(migration).toContain('stripe_endpoint_id')
    expect(migration).toContain('stripe_credential_id')
    expect(migration).toContain('references public.credentials(id)')
  })
})
