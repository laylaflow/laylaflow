import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { AUDIT_ACTIONS, isDomainAuditedRoute } from '@/services/audit-domain-events'

const root = process.cwd()
const read = (relative: string) => fs.readFileSync(path.join(root, relative), 'utf8')

describe('webhook delivery lifecycle reconciliation', () => {
  test('source webhook identity is persisted on the original execution', () => {
    const engine = read('src/services/execution-engine.ts')
    const handler = read('src/services/webhook-handler.ts')
    const migration = read('supabase/migrations/0139_webhook_delivery_lifecycle_reconciliation.sql')
    expect(engine).toContain('sourceWebhookId?: string')
    expect(engine).toContain('source_webhook_id: params.sourceWebhookId')
    expect(handler).toContain('sourceWebhookId: String(webhook.id)')
    expect(migration).toContain('references public.webhooks(id) on delete set null')
    expect(migration).toContain('idx_executions_source_webhook_created')
  })

  test('history classifies orphaned, stale, terminal, and ambiguous lifecycle states', () => {
    const route = read('src/app/api/v1/webhooks/[id]/deliveries/route.ts')
    for (const marker of [
      'STALE_RESERVATION_MS',
      'STALE_QUEUED_MS',
      'stale_reservation',
      'missing_execution',
      'attached_pending',
      'stale_queued',
      'ledger_execution_mismatch',
      'unknown_execution_status',
      'missing_delivery_record',
      'source_webhook_id',
      'safe_to_reconcile',
      'source_execution_scan_limit',
      'sample_size: enriched.length',
      'total_deliveries: count ?? 0',
      'missing_delivery_records: sourceMissingDeliveryCount',
      'sourceLedgerRows',
      'reservation_token',
      'unattached_execution_recovery_pending',
      'unattached_terminal_execution',
      'reservation_execution_mismatch',
      'execution_id.in.',
      'reservation_token.in.',
      'ageMs < STALE_RESERVATION_MS',
    ]) expect(route).toContain(marker)
    expect(route).toContain(".eq('project_id', String(webhook.project_id))")
    expect(route).toContain(".eq('source_webhook_id', webhookId)")
    expect(route).toContain(".is('replay_of', null)")
    expect(route).not.toContain('counts.ambiguous += 1')
  })

  test('only attached reservations with an existing same-project execution can be repaired', () => {
    const migration = read('supabase/migrations/0139_webhook_delivery_lifecycle_reconciliation.sql')
    const route = read('src/app/api/v1/webhooks/[id]/deliveries/route.ts')
    expect(migration).toContain('e.project_id = p_project_id')
    expect(migration).toContain("wd.status = 'pending'")
    expect(migration).toContain('wd.attached_at is not null')
    expect(migration).toContain('wd.execution_id is not null')
    expect(migration).toContain('for update of wd skip locked')
    expect(migration).toContain('to service_role')
    expect(route).toContain("requireOrgRole(ctx, ['owner', 'admin'])")
    expect(route).toContain("rpc('reconcile_webhook_delivery_for_endpoint'")
    expect(route).toContain('WEBHOOK_DELIVERY_RECONCILED')
    expect(route).not.toContain("rpc('reconcile_webhook_deliveries'")
  })

  test('workspace shows lifecycle counts, issues, and safe reconciliation without removing retry history', () => {
    const ui = read('src/components/webhooks/webhooks-page.tsx')
    expect(ui).toContain('Delivery lifecycle')
    expect(ui).toContain('Status counts cover the {lifecycleByWebhook[webhook.id].sample_size} most recent ledger records')
    expect(ui).toContain('Reconcile safe reservations')
    expect(ui).toContain('manual review required')
    expect(ui).toContain('Stale queued and missing-ledger states are never automatically re-enqueued')
    expect(ui).toContain('Retry lineage (')
    expect(ui).toContain('reservation_token: string | null')
    expect(ui).toContain('delivery.execution_id || delivery.reservation_token')
    expect(ui).toContain('retry_chain!.map')
  })

  test('reconciliation is a structured, route-scoped domain audit event', () => {
    expect(AUDIT_ACTIONS.WEBHOOK_DELIVERY_RECONCILED).toBe('webhook_delivery.reconciled')
    expect(isDomainAuditedRoute('/api/v1/webhooks/hook-123/deliveries')).toBe(true)
  })

  test('unattached reservations resolve their reservation-token execution before reporting missing ledger records', () => {
    const route = read('src/app/api/v1/webhooks/[id]/deliveries/route.ts')
    expect(route).toContain(".select('execution_id, reservation_token, status")
    expect(route).toContain("String(reservationExecution.source_webhook_id || '') === webhookId")
    expect(route).toContain('unattached_execution_recovery_pending')
    expect(route).toContain('must not be reclaimed')
    expect(route).toContain('reservation_execution_mismatch')
    expect(route).toContain("[row.execution_id, row.reservation_token]")
    expect(route).toContain('effectiveExecutionId')
  })

})
