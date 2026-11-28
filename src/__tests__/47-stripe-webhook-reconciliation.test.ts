import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = process.cwd()

describe('Stripe webhook endpoint reconciliation', () => {
  test('service reads and validates the remote endpoint without mutating it', () => {
    const service = fs.readFileSync(path.join(ROOT, 'src/services/stripe-webhook-endpoints.ts'), 'utf8')
    const reader = service.slice(service.indexOf('export async function getStripeWebhookEndpoint'))
    expect(reader).toContain("apiKey, 'GET', `webhook_endpoints/${encodeURIComponent(endpointId)}`")
    expect(reader).toContain("result.status !== 'enabled' && result.status !== 'disabled'")
    expect(reader).toContain('result.enabled_events.some((event) => typeof event !== \'string\')')
    expect(reader).toContain('return null')
    expect(reader).not.toContain("'POST'")
    expect(reader).not.toContain("'DELETE'")
  })

  test('sync API enforces tenant access and administrator authorization', () => {
    const route = fs.readFileSync(path.join(ROOT, 'src/app/api/v1/webhooks/[id]/sync/route.ts'), 'utf8')
    expect(route).toContain("requireOrgRole(ctx, ['owner', 'admin'])")
    expect(route).toContain('verifyOrgAccess(TABLES.webhooks, params.id, ctx.orgId)')
    expect(route).toContain(".eq('id', credentialId).eq('project_id', String(webhook.project_id))")
    expect(route).toContain("['stripe', 'shopify', 'github', 'telegram'].includes(provider)")
    expect(route).toContain('getStripeWebhookEndpoint(apiKey, endpointId)')
  })

  test('missing remote endpoints and configuration drift are reported without local writes', () => {
    const route = fs.readFileSync(path.join(ROOT, 'src/app/api/v1/webhooks/[id]/sync/route.ts'), 'utf8')
    expect(route).toContain('remoteMissing: true')
    expect(route).toContain('endpoint_missing_in_stripe')
    expect(route).toContain("checkedRemote.status !== (localActive ? 'enabled' : 'disabled')")
    expect(route).toContain("differences.push('event_types')")
    expect(route).toContain("differences.push('destination_url')")
    const stripeRoute = route.slice(route.indexOf('const endpointId = String(webhook.stripe_endpoint_id'))
    expect(stripeRoute.slice(stripeRoute.indexOf('if (!remote)'), stripeRoute.indexOf('let localActive'))).not.toContain('.update(')
  })

  test('webhook workspace exposes the live Stripe check and renders its result', () => {
    const ui = fs.readFileSync(path.join(ROOT, 'src/components/webhooks/webhooks-page.tsx'), 'utf8')
    expect(ui).toContain('/sync')
    expect(ui).toContain('Check Stripe')
    expect(ui).toContain('Configuration drift detected')
    expect(ui).toContain('Stripe endpoint missing')
    expect(ui).toContain('Stripe configuration matches LaylaFlow')
  })
})
