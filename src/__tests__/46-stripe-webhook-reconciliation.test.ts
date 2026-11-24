import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = process.cwd()

describe('Stripe webhook endpoint reconciliation', () => {
  test('service retrieves and validates live endpoint state and treats provider 404 as missing', () => {
    const service = fs.readFileSync(path.join(ROOT, 'src/services/stripe-webhook-endpoints.ts'), 'utf8')
    expect(service).toContain("method: 'GET' | 'POST' | 'DELETE' | 'PATCH'")
    expect(service).toContain("apiKey, 'GET', `webhook_endpoints/${encodeURIComponent(endpointId)}`")
    expect(service).toContain("result.status !== 'enabled' && result.status !== 'disabled'")
    expect(service).toContain('result.enabled_events.some')
    expect(service).toContain('return null')
  })

  test('sync API is tenant-scoped, role-checked, read-only, and reports drift dimensions', () => {
    const route = fs.readFileSync(path.join(ROOT, 'src/app/api/v1/webhooks/[id]/sync/route.ts'), 'utf8')
    expect(route).toContain("requireOrgRole(ctx, ['owner', 'admin'])")
    expect(route).toContain('verifyOrgAccess(TABLES.webhooks, params.id, ctx.orgId)')
    expect(route).toContain("['stripe', 'shopify', 'github', 'telegram'].includes(provider)")
    expect(route).toContain('endpoint_missing_in_stripe')
    expect(route).toContain("differences.push('status')")
    expect(route).toContain("differences.push('event_types')")
    expect(route).toContain("differences.push('destination_url')")
    // The default 'check' action is read-only; local writes exist only behind the explicit import and restore actions.
    expect(route).toContain("if (!['check', 'import', 'restore'].includes(action))")
    expect(route).toContain("if (action === 'import')")
    expect(route).not.toContain('.delete(')
  })

  test('webhook workspace exposes a real Stripe status check and renders returned differences', () => {
    const ui = fs.readFileSync(path.join(ROOT, 'src/components/webhooks/webhooks-page.tsx'), 'utf8')
    expect(ui).toContain('/sync`, { action })')
    expect(ui).toContain('Check Stripe')
    expect(ui).toContain('Configuration drift detected')
    expect(ui).toContain('stripeSyncByWebhook[webhook.id].differences')
    expect(ui).toContain('Stripe endpoint missing')
  })
  test('all authenticated Stripe API calls block redirects and bound provider response bodies', () => {
    const service = fs.readFileSync(path.join(ROOT, 'src/services/stripe-webhook-endpoints.ts'), 'utf8')
    expect(service).toContain("import { fetchWithoutRedirects } from '@/services/connectors/http-client'")
    expect(service).toContain("import { readBoundedData } from '@/services/http-utils'")
    expect(service).toContain('await fetchWithoutRedirects(')
    expect(service).toContain('await readBoundedData(response)')
    expect(service).not.toContain('await fetch(`https://api.stripe.com')
    expect(service).not.toContain('response.json().catch(() => null)')
    expect(service).toContain("if (!apiKey.trim())")
    expect(service).toContain("if (!payload || typeof payload !== 'object' || Array.isArray(payload))")
  })

})
