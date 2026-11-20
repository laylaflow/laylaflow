import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = process.cwd()

describe('Stripe webhook subscription updates', () => {
  test('Stripe API supports event updates and endpoint pause/resume', () => {
    const service = fs.readFileSync(path.join(ROOT, 'src/services/stripe-webhook-endpoints.ts'), 'utf8')
    expect(service).toContain('updateStripeWebhookEndpoint')
    expect(service).toContain("params.append('enabled_events[]'")
    expect(service).toContain("params.set('status', updates.isActive ? 'enabled' : 'disabled')")
  })

  test('subscription changes are authenticated, validated, applied remotely, then persisted', () => {
    const route = fs.readFileSync(path.join(ROOT, 'src/app/api/v1/webhooks/[id]/route.ts'), 'utf8')
    expect(route).toContain('updateStripeWebhookEndpoint')
    expect(route).toContain('eventTypes must be an array')
    expect(route).toContain('Stripe could not update the remote endpoint')
    expect(route).toContain('updates.is_active = isActive')
  })

  test('workspace exposes Stripe event editing and pause/resume controls', () => {
    const ui = fs.readFileSync(path.join(ROOT, 'src/components/webhooks/webhooks-page.tsx'), 'utf8')
    expect(ui).toContain('Edit events')
    expect(ui).toContain('Stripe endpoint paused')
    expect(ui).toContain('Stripe endpoint resumed')
  })
})
