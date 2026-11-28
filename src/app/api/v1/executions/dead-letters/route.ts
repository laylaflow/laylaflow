import { createHandlers, ok, parsePagination, paginatedResponse, getOrgProjectIds } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { redactSensitive } from '@/lib/redaction'
import { decodeSensitiveField } from '@/services/data-encryption'

/**
 * Dead-letter visibility (Phase 2 work package 2.4): executions the queue
 * terminally dead-lettered instead of retrying forever. Operator-facing:
 * reason codes and sealed error messages only — no trigger payloads and no
 * secrets. Dead-lettered runs can be retried through the existing replay
 * endpoints.
 */
const handlers = createHandlers({
  async GET(req, ctx, _params) {
    const { page, pageSize } = parsePagination(req)
    const projectIds = await getOrgProjectIds(ctx.orgId)
    if (projectIds.length === 0) return ok(paginatedResponse([], page, pageSize, 0))

    const { data, count } = await supabaseAdmin
      .from(TABLES.executions)
      .select('id,workflow_id,project_id,workflow_version,triggered_by,status,dead_letter_reason,queue_republish_count,queue_deferred_at,started_at,finished_at,duration_ms,created_at,error,workflows!executions_workflow_id_fkey(id,name,project_id)', { count: 'exact' })
      .in('project_id', projectIds)
      .not('dead_letter_reason', 'is', null)
      .order('finished_at', { ascending: false })
      .range((page - 1) * pageSize, page * pageSize - 1)

    const safeRows = (data || []).map((row) => ({
      ...row,
      error: redactSensitive(decodeSensitiveField('executions', 'error', row.error)),
    }))
    return ok(paginatedResponse(safeRows, page, pageSize, count ?? 0))
  },
})

export const { GET } = handlers
