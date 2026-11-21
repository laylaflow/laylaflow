import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = process.cwd()

describe('Explicit Stripe webhook reconciliation actions', () => {
  test('service validates and sends a replacement HTTPS destination URL', () => {
    const service = fs.readFileSync(path.join(ROOT, 'src/services/stripe-webhook-endpoints.ts'), 'utf8')
    const update = service.slice(service.indexOf('export async function updateStripeWebhookEndpoint'))
    expect(update).toContain('url?: string')
    expect(update).toContain("parsedUrl.protocol !== 'https:'")
    expect(update).toContain("params.set('url', parsedUrl.toString())")
    expect(update).toContain("params.set('disabled', updates.isActive ? 'false' : 'true')")
  })

  test('sync API validates check, import and restore actions', () => {
    const route = fs.readFileSync(path.join(ROOT, 'src/app/api/v1/webhooks/[id]/sync/route.ts'), 'utf8')
    expect(route).toContain("['check', 'import', 'restore'].includes(action)")
    expect(route).toContain("if (action === 'import')")
    expect(route).toContain("else if (action === 'restore')")
    expect(route).toContain("eventTypes: localEvents")
    expect(route).toContain('url: expectedUrl')
  })

  test('import updates only FlowPilot status and event filters with project scoping', () => {
    const route = fs.readFileSync(path.join(ROOT, 'src/app/api/v1/webhooks/[id]/sync/route.ts'), 'utf8')
    expect(route).toContain('.update({ is_active: localActive, event_types: localEvents })')
    expect(route).toContain(".eq('id', params.id).eq('project_id', String(webhook.project_id))")
    expect(route).toContain('.select(\'id\').maybeSingle()')
    expect(route).toContain('Destination URL remains controlled by the LaylaFlow endpoint path')
  })

  test('restore requires confirmation and is exposed only for an existing drifted endpoint', () => {
    const ui = fs.readFileSync(path.join(ROOT, 'src/components/webhooks/webhooks-page.tsx'), 'utf8')
    expect(ui).toContain('Import Stripe settings')
    expect(ui).toContain('Restore FlowPilot settings')
    expect(ui).toContain('window.confirm(\'Overwrite the Stripe endpoint status')
    expect(ui).toContain("stripeSyncByWebhook[webhook.id]?.drift && !stripeSyncByWebhook[webhook.id]?.remoteMissing")
    expect(ui).toContain("{ action }")
    expect(ui).toContain('setWebhooks((current) => current.map((row) => row.id === webhook.id')
  })

  test('a missing provider endpoint is never silently recreated or overwritten', () => {
    const route = fs.readFileSync(path.join(ROOT, 'src/app/api/v1/webhooks/[id]/sync/route.ts'), 'utf8')
    const stripeRoute = route.slice(route.indexOf('const endpointId = String(webhook.stripe_endpoint_id'))
    const missingBranch = stripeRoute.slice(stripeRoute.indexOf('if (!remote)'), stripeRoute.indexOf('let localActive'))
    expect(missingBranch).toContain('remoteMissing: true')
    expect(missingBranch).toContain('signing secret cannot be recovered')
    expect(missingBranch).not.toContain('createStripeWebhookEndpoint')
    expect(missingBranch).not.toContain('.update(')
  })
})
