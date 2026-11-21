import { createHandlers, ok, notFound, serverError, verifyOrgAccess } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'

const handlers = createHandlers({
  async GET(_req, ctx, params) {
    const webhookId = params.id
    const webhook = await verifyOrgAccess('webhooks', webhookId, ctx.orgId)
    if (!webhook) return notFound('Webhook not found')

    const { data, count, error } = await supabaseAdmin
      .from('webhook_deliveries')
      .select('execution_id, status, created_at, updated_at, delivery_identity_hash, provider_delivery_id, provider_delivery_id_trust', { count: 'exact' })
      .eq('webhook_id', webhookId)
      .order('created_at', { ascending: false })
      .limit(50)

    if (error) return serverError('Failed to load webhook delivery history')
    const executionIds = (data || []).map((row) => String(row.execution_id))
    const { data: executions, error: executionsError } = executionIds.length
      ? await supabaseAdmin.from(TABLES.executions).select('id, status, finished_at').eq('project_id', String(webhook.project_id)).in('id', executionIds)
      : { data: [], error: null }
    if (executionsError) return serverError('Failed to load workflow execution status')
    const executionById = new Map((executions || []).map((execution) => [String(execution.id), execution]))
    const { data: retries, error: retriesError } = executionIds.length
      ? await supabaseAdmin.from(TABLES.executions).select('id, replay_of, status, created_at').eq('project_id', String(webhook.project_id)).in('replay_of', executionIds).order('created_at', { ascending: false })
      : { data: [], error: null }
    if (retriesError) return serverError('Failed to load webhook retry status')
    const retryByOriginalId = new Map<string, { id: string; status: string | null }>()
    for (const retry of retries || []) {
      const originalId = String(retry.replay_of)
      if (!retryByOriginalId.has(originalId)) {
        retryByOriginalId.set(originalId, { id: String(retry.id), status: retry.status == null ? null : String(retry.status) })
      }
    }
    const enriched = (data || []).map((delivery) => {
      const retry = retryByOriginalId.get(String(delivery.execution_id))
      return {
        ...delivery,
        execution_status: executionById.get(String(delivery.execution_id))?.status ?? 'unknown',
        execution_finished_at: executionById.get(String(delivery.execution_id))?.finished_at ?? null,
        retry_execution_id: retry?.id ?? null,
        retry_status: retry?.status ?? null,
      }
    })
    const response = ok({ data: enriched, total: count ?? 0, limit: 50 })
    response.headers.set('Cache-Control', 'no-store, private')
    return response
  },
})

export const { GET } = handlers
