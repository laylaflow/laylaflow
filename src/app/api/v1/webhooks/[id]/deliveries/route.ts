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
    // Retry executions can themselves be retried. Walk the replay_of graph
    // from each original provider execution so the ledger presents the entire
    // lineage, not only the first retry. Every query remains project-scoped.
    const retryByOriginalId = new Map<string, Array<{ id: string; status: string | null; created_at: string; parent_execution_id: string }>>()
    let frontier = executionIds
    const visited = new Set(executionIds)
    let retryCount = 0
    let retryChainTruncated = false
    for (let depth = 0; frontier.length > 0 && depth < 20 && retryCount < 500; depth += 1) {
      const nextFrontier: string[] = []
      // Batch parent IDs to keep PostgREST query URLs bounded even for large
      // retry trees; the global 500-descendant cap applies across all batches.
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
          const entry = {
            id: retryId,
            status: retry.status == null ? null : String(retry.status),
            created_at: String(retry.created_at),
            parent_execution_id: originalId,
          }
          retryByOriginalId.set(originalId, [...(retryByOriginalId.get(originalId) || []), entry])
          nextFrontier.push(retryId)
          if (retryCount >= 500) {
            retryChainTruncated = true
            break
          }
        }
      }
      frontier = nextFrontier
    }
    if (frontier.length > 0) retryChainTruncated = true
    const enriched = (data || []).map((delivery) => {
      const rootId = String(delivery.execution_id)
      const retryChain: Array<{ id: string; status: string | null; created_at: string; parent_execution_id: string; depth: number }> = []
      const seen = new Set<string>([rootId])
      const appendDescendants = (parentId: string, depth: number) => {
        for (const retry of retryByOriginalId.get(parentId) || []) {
          if (seen.has(retry.id)) continue
          seen.add(retry.id)
          retryChain.push({ ...retry, depth })
          appendDescendants(retry.id, depth + 1)
        }
      }
      appendDescendants(rootId, 1)
      return {
        ...delivery,
        execution_status: executionById.get(rootId)?.status ?? 'unknown',
        execution_finished_at: executionById.get(rootId)?.finished_at ?? null,
        retry_chain: retryChain,
        retry_chain_truncated: retryChainTruncated,
        // Keep the previous one-retry fields for older workspace clients.
        retry_execution_id: retryChain[0]?.id ?? null,
        retry_status: retryChain[0]?.status ?? null,
      }
    })
    const response = ok({ data: enriched, total: count ?? 0, limit: 50 })
    response.headers.set('Cache-Control', 'no-store, private')
    return response
  },
})

export const { GET } = handlers
