import { createHandlers, ok, notFound, serverError, verifyOrgAccess, requireOrgRole } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { AUDIT_ACTIONS, writeDomainAuditEvent } from '@/services/audit-domain-events'
import logger from '@/lib/logger'

const STALE_RESERVATION_MS = 2 * 60 * 1000
const STALE_QUEUED_MS = 5 * 60 * 1000

function executionLifecycle(status: unknown): 'queued' | 'running' | 'completed' | 'failed' | 'ambiguous' {
  switch (String(status || '').toLowerCase()) {
    case 'pending': return 'queued'
    case 'running': return 'running'
    case 'completed': return 'completed'
    case 'failed':
    case 'timeout':
    case 'cancelled': return 'failed'
    default: return 'ambiguous'
  }
}

const handlers = createHandlers({
  async GET(_req, ctx, params) {
    const webhookId = params.id
    const webhook = await verifyOrgAccess('webhooks', webhookId, ctx.orgId)
    if (!webhook) return notFound('Webhook not found')

    const { data, count, error } = await supabaseAdmin
      .from('webhook_deliveries')
      .select('execution_id, reservation_token, status, created_at, updated_at, attached_at, delivery_identity_hash, provider_delivery_id, provider_delivery_id_trust', { count: 'exact' })
      .eq('webhook_id', webhookId)
      .order('created_at', { ascending: false })
      .limit(50)

    if (error) return serverError('Failed to load webhook delivery history')
    const executionIds = [...new Set((data || []).flatMap((row) => [row.execution_id, row.reservation_token])
      .filter((id): id is string => typeof id === 'string' && id.length > 0))]
    const { data: executions, error: executionsError } = executionIds.length
      ? await supabaseAdmin.from(TABLES.executions).select('id, status, finished_at, created_at, source_webhook_id').eq('project_id', String(webhook.project_id)).in('id', executionIds)
      : { data: [], error: null }
    if (executionsError) return serverError('Failed to load workflow execution status')
    const executionById = new Map((executions || []).map((execution) => [String(execution.id), execution]))
    // Preserve the full nested retry history for each original provider delivery.
    const retryByParentId = new Map<string, Array<{ id: string; status: string | null; created_at: string; parent_execution_id: string }>>()
    let frontier = executionIds
    const visited = new Set(executionIds)
    let retryCount = 0
    let retryChainTruncated = false
    for (let depth = 0; frontier.length > 0 && depth < 20 && retryCount < 500; depth += 1) {
      const nextFrontier: string[] = []
      for (let offset = 0; offset < frontier.length && retryCount < 500; offset += 50) {
        const parentBatch = frontier.slice(offset, offset + 50)
        const { data: retryRows, error: retriesError } = await supabaseAdmin
          .from(TABLES.executions)
          .select('id, replay_of, status, created_at')
          .eq('project_id', String(webhook.project_id))
          .in('replay_of', parentBatch)
          .order('created_at', { ascending: true })
          .limit(Math.min(500 - retryCount, 500))
        if (retriesError) return serverError('Failed to load webhook retry lineage')
        for (const retry of retryRows || []) {
          const retryId = String(retry.id)
          const originalId = String(retry.replay_of)
          if (visited.has(retryId)) continue
          visited.add(retryId)
          retryCount += 1
          retryByParentId.set(originalId, [...(retryByParentId.get(originalId) || []), {
            id: retryId,
            status: retry.status == null ? null : String(retry.status),
            created_at: String(retry.created_at),
            parent_execution_id: originalId,
          }])
          nextFrontier.push(retryId)
          if (retryCount >= 500) { retryChainTruncated = true; break }
        }
      }
      frontier = nextFrontier
    }
    if (frontier.length > 0) retryChainTruncated = true

    // Source endpoint identity makes the reverse integrity check deterministic:
    // webhook executions without a delivery ledger row can now be surfaced.
    const { data: sourceExecutions, error: sourceExecutionsError } = await supabaseAdmin
      .from(TABLES.executions)
      .select('id, status, created_at')
      .eq('project_id', String(webhook.project_id))
      .eq('source_webhook_id', webhookId)
      .is('replay_of', null)
      .order('created_at', { ascending: false })
      .limit(100)
    if (sourceExecutionsError) return serverError('Failed to inspect webhook execution ledger integrity')
    const sourceExecutionIds = (sourceExecutions || []).map((execution) => String(execution.id))
    const { data: sourceLedgerRows, error: sourceLedgerError } = sourceExecutionIds.length
      ? await supabaseAdmin.from('webhook_deliveries').select('execution_id, reservation_token')
        .eq('webhook_id', webhookId)
        .or(`execution_id.in.(${sourceExecutionIds.join(',')}),reservation_token.in.(${sourceExecutionIds.join(',')})`)
      : { data: [], error: null }
    if (sourceLedgerError) return serverError('Failed to verify webhook execution ledger links')

    const now = Date.now()
    const issues: Array<{ id: string; type: string; severity: 'warning' | 'critical'; message: string; age_minutes: number; safe_to_reconcile: boolean }> = []
    const counts = { accepted: 0, queued: 0, running: 0, completed: 0, failed: 0, ambiguous: 0, issues: 0 }
    const enriched = (data || []).map((delivery) => {
      const rootId = delivery.execution_id ? String(delivery.execution_id) : null
      const reservationExecutionId = !rootId && typeof delivery.reservation_token === 'string'
        ? delivery.reservation_token
        : null
      const reservationExecution = reservationExecutionId ? executionById.get(reservationExecutionId) : null
      const reservationExecutionMatches = Boolean(reservationExecution
        && String(reservationExecution.source_webhook_id || '') === webhookId)
      const effectiveExecutionId = rootId || (reservationExecutionMatches ? reservationExecutionId : null)
      const execution = rootId
        ? executionById.get(rootId)
        : reservationExecutionMatches ? reservationExecution : null
      const ageMs = Math.max(0, now - Date.parse(String(delivery.updated_at || delivery.created_at)))
      const ageMinutes = Math.floor(ageMs / 60000)
      let lifecycle: 'accepted' | 'queued' | 'running' | 'completed' | 'failed' | 'ambiguous' = 'accepted'
      let issue: { type: string; severity: 'warning' | 'critical'; message: string; safe: boolean } | null = null

      if (!rootId && reservationExecutionMatches && reservationExecution) {
        lifecycle = String(reservationExecution.status) === 'pending'
          ? 'accepted'
          : executionLifecycle(reservationExecution.status)
        if (String(reservationExecution.status) === 'pending') {
          issue = {
            type: 'unattached_execution_recovery_pending',
            severity: 'warning',
            message: 'The reservation token matches this webhook’s pending execution. Worker recovery must attach and finalize it before queue publication; this reservation must not be reclaimed.',
            safe: false,
          }
        } else {
          issue = {
            type: 'unattached_terminal_execution',
            severity: 'warning',
            message: `The unattached reservation points to an existing execution in ${String(reservationExecution.status)} state. Manual review is required before retrying.`,
            safe: false,
          }
        }
      } else if (!rootId && reservationExecution) {
        lifecycle = 'ambiguous'
        issue = {
          type: 'reservation_execution_mismatch',
          severity: 'critical',
          message: 'The reservation token points to an execution that belongs to a different webhook. Automatic repair and reclaim are blocked.',
          safe: false,
        }
      } else if (!rootId) {
        lifecycle = ageMs >= STALE_RESERVATION_MS ? 'ambiguous' : 'accepted'
        if (ageMs >= STALE_RESERVATION_MS) issue = { type: 'stale_reservation', severity: 'warning', message: 'Reservation has no attached execution. A later matching delivery may reclaim it after the stale-reservation guard confirms no recoverable execution exists.', safe: false }
      } else if (!execution) {
        lifecycle = 'ambiguous'
        issue = { type: 'missing_execution', severity: 'critical', message: 'The delivery references an execution that is missing from this project.', safe: false }
      } else {
        lifecycle = executionLifecycle(execution.status)
        if (delivery.status === 'pending' && delivery.attached_at) {
          issue = { type: 'attached_pending', severity: 'warning', message: 'Execution exists, but the delivery reservation did not finish its queued transition.', safe: true }
        } else if (delivery.status === 'queued' && String(execution.status) === 'pending' && ageMs >= STALE_QUEUED_MS) {
          issue = { type: 'stale_queued', severity: 'warning', message: 'Execution remains pending beyond the queue delay threshold. Queue publication may already have happened; inspect before retrying.', safe: false }
        } else if (delivery.status === 'failed' && !['failed', 'timeout', 'cancelled'].includes(String(execution.status))) {
          lifecycle = 'ambiguous'
          issue = { type: 'ledger_execution_mismatch', severity: 'warning', message: 'The delivery ledger says failed while its execution is not terminal-failed.', safe: false }
        } else if (lifecycle === 'ambiguous') {
          issue = { type: 'unknown_execution_status', severity: 'warning', message: 'Execution status is not recognized by the delivery lifecycle monitor.', safe: false }
        }
      }

      counts[lifecycle] += 1
      if (issue) {
        counts.issues += 1
        issues.push({ id: effectiveExecutionId || `reservation:${delivery.created_at}`, type: issue.type, severity: issue.severity, message: issue.message, age_minutes: ageMinutes, safe_to_reconcile: issue.safe })
      }
      const retryChain: Array<{ id: string; status: string | null; created_at: string; parent_execution_id: string; depth: number }> = []
      const retrySeen = new Set<string>(effectiveExecutionId ? [effectiveExecutionId] : [])
      const appendDescendants = (parentId: string, depth: number) => {
        for (const retry of retryByParentId.get(parentId) || []) {
          if (retrySeen.has(retry.id)) continue
          retrySeen.add(retry.id)
          retryChain.push({ ...retry, depth })
          appendDescendants(retry.id, depth + 1)
        }
      }
      if (effectiveExecutionId) appendDescendants(effectiveExecutionId, 1)
      return {
        ...delivery,
        execution_status: execution?.status ?? (rootId ? 'missing' : reservationExecution ? reservationExecution.status : null),
        execution_finished_at: execution?.finished_at ?? reservationExecution?.finished_at ?? null,
        lifecycle,
        lifecycle_issue: issue?.type ?? null,
        retry_chain: retryChain,
        retry_chain_truncated: retryChainTruncated,
        retry_execution_id: retryChain[0]?.id ?? null,
        retry_status: retryChain[0]?.status ?? null,
      }
    })

    // Reverse integrity: source-tagged original webhook executions must have a
    // matching delivery row. Never synthesize an idempotency key or requeue one.
    let sourceMissingDeliveryCount = 0
    const ledgerExecutionIds = new Set([
      ...executionIds,
      ...(sourceLedgerRows || []).flatMap((row) => [row.execution_id, row.reservation_token])
        .filter((id): id is string => typeof id === 'string' && id.length > 0),
    ])
    for (const execution of sourceExecutions || []) {
      const id = String(execution.id)
      if (ledgerExecutionIds.has(id)) continue
      const ageMs = Math.max(0, now - Date.parse(String(execution.created_at)))
      // A source execution can briefly precede delivery attachment. Only report
      // the reverse-ledger gap after the same two-minute reservation recovery window.
      if (ageMs < STALE_RESERVATION_MS) continue
      issues.push({
        id,
        type: 'missing_delivery_record',
        severity: 'critical',
        message: 'A webhook-triggered execution exists without a corresponding delivery ledger row. Automatic repair is disabled because its authenticated delivery identity is unavailable.',
        age_minutes: Math.floor(ageMs / 60000),
        safe_to_reconcile: false,
      })
      counts.issues += 1
      sourceMissingDeliveryCount += 1
    }

    const response = ok({
      data: enriched,
      total: count ?? 0,
      limit: 50,
      lifecycle: {
        counts,
        sample_size: enriched.length,
        total_deliveries: count ?? 0,
        integrity: { missing_delivery_records: sourceMissingDeliveryCount },
        issues: issues.slice(0, 100),
        checked_at: new Date().toISOString(),
        source_execution_scan_limit: 100,
      },
    })
    response.headers.set('Cache-Control', 'no-store, private')
    return response
  },
  async POST(_req, ctx, params) {
    const denial = requireOrgRole(ctx, ['owner', 'admin'])
    if (denial) return denial
    const webhook = await verifyOrgAccess('webhooks', params.id, ctx.orgId)
    if (!webhook) return notFound('Webhook not found')

    const { data, error } = await supabaseAdmin.rpc('reconcile_webhook_delivery_for_endpoint', {
      p_webhook_id: params.id,
      p_project_id: String(webhook.project_id),
      p_limit: 100,
    })
    if (error) {
      logger.error({ error, webhookId: params.id, projectId: webhook.project_id }, 'Webhook delivery lifecycle reconciliation failed')
      return serverError('Unable to reconcile safe webhook delivery reservations')
    }
    const repaired = Number(data || 0)
    await writeDomainAuditEvent(_req, ctx, AUDIT_ACTIONS.WEBHOOK_DELIVERY_RECONCILED, 'webhook', params.id, {
      repairedReservations: repaired,
      scope: 'attached_pending_with_existing_project_execution',
    })
    const response = ok({ repaired, message: repaired ? `Reconciled ${repaired} attached delivery reservation(s).` : 'No safe delivery reservation repairs were needed.' })
    response.headers.set('Cache-Control', 'no-store, private')
    return response
  },
})

export const { GET, POST } = handlers
