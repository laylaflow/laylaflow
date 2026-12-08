import { createHandlers, ok, parsePagination, paginatedResponse, getOrgProjectIds } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { redactSensitive } from '@/lib/redaction'
import { decodeSensitiveField } from '@/services/data-encryption'

const handlers = createHandlers({
  async GET(req, ctx, _params) {
    const { page, pageSize } = parsePagination(req)
    const projectIds = await getOrgProjectIds(ctx.orgId)
    if (projectIds.length === 0) return ok(paginatedResponse([], page, pageSize, 0))

    const url = new URL(req.url)
    const workflowId = url.searchParams.get('workflowId')
    const status = url.searchParams.get('status')

    let query = supabaseAdmin
      .from(TABLES.executions)
      .select('id,workflow_id,project_id,workflow_version,triggered_by,trigger_data,status,current_node_id,started_at,finished_at,duration_ms,created_at,error,workflows!executions_workflow_id_fkey(id,name,project_id)', { count: 'exact' })
      .in('project_id', projectIds)
      .order('created_at', { ascending: false })
      .range((page - 1) * pageSize, page * pageSize - 1)

    if (workflowId) query = query.eq('workflow_id', workflowId)
    if (status) query = query.eq('status', status)

    const { data, count } = await query
    const safeRows = (data || []).map((row) => ({
      ...row,
      trigger_data: redactSensitive(decodeSensitiveField('executions', 'trigger_data', row.trigger_data)),
      error: redactSensitive(decodeSensitiveField('executions', 'error', row.error)),
    }))
    return ok(paginatedResponse(safeRows, page, pageSize, count ?? 0))
  },
})

export const { GET } = handlers
