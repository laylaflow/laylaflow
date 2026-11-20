import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = process.cwd()

describe('Stripe webhook reconciliation audit trail', () => {
  test('reconciliation route is registered for structured domain auditing', () => {
    const audit = fs.readFileSync(path.join(ROOT, 'src/services/audit-domain-events.ts'), 'utf8')
    expect(audit).toContain("STRIPE_WEBHOOK_RECONCILIATION_CHECKED: 'stripe_webhook.reconciliation_checked'")
    expect(audit).toContain("STRIPE_WEBHOOK_RECONCILIATION_MISSING: 'stripe_webhook.reconciliation_missing'")
    expect(audit).toContain("STRIPE_WEBHOOK_RECONCILIATION_IMPORTED: 'stripe_webhook.reconciliation_imported'")
    expect(audit).toContain("STRIPE_WEBHOOK_RECONCILIATION_RESTORED: 'stripe_webhook.reconciliation_restored'")
    expect(audit).toContain("/^\\/api\\/v1\\/webhooks\\/[^/]+\\/sync$/")
  })

  test('successful checks and reconciliation mutations record resource-scoped outcome metadata', () => {
    const route = fs.readFileSync(path.join(ROOT, 'src/app/api/v1/webhooks/[id]/sync/route.ts'), 'utf8')
    expect(route).toContain('writeDomainAuditEvent(req, ctx')
    expect(route).toContain("'webhook', params.id")
    expect(route).toContain('remoteMissing: true, differences')
    expect(route).toContain('AUDIT_ACTIONS.STRIPE_WEBHOOK_RECONCILIATION_MISSING')
    expect(route).toContain('remoteStatus: checkedRemote.status')
    expect(route).toContain('remoteEventCount: checkedRemote.enabled_events.length')
  })
})
