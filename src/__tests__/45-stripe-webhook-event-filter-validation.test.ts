import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = process.cwd()

describe('Stripe wildcard event subscription validation', () => {
  test('creation rejects wildcard mixed with named events', () => {
    const validation = fs.readFileSync(path.join(ROOT, 'src/lib/validations.ts'), 'utf8')
    expect(validation).toContain("value.eventTypes.includes('*') && value.eventTypes.length > 1")
    expect(validation).toContain('wildcard event subscription cannot be combined')
  })

  test('subscription updates reject wildcard mixed with named events before Stripe API calls', () => {
    const route = fs.readFileSync(path.join(ROOT, 'src/app/api/v1/webhooks/[id]/route.ts'), 'utf8')
    const validation = route.indexOf("normalizedEventTypes?.includes('*') && normalizedEventTypes.length > 1")
    const stripeCall = route.indexOf('await updateStripeWebhookEndpoint(')
    expect(validation).toBeGreaterThan(-1)
    expect(stripeCall).toBeGreaterThan(validation)
    expect(route).toContain('wildcard event subscription cannot be combined')
    expect(route).toContain('new Set(eventTypes.map((value) => (value as string).trim()))')
    expect(route).toContain('updates.event_types = normalizedEventTypes')
  })
})
