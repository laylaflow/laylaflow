import { createHandlers, ok, notFound, parsePagination, paginatedResponse, verifyOrgAccess, AuthContext } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'

const handlers = createHandlers({
  async GET(req, ctx, params) {
    const id = params.id
    const workflow = await verifyOrgAccess(TABLES.workflows, id, ctx.orgId)
    if (!workflow) return notFound('Workflow not found')

    const { page, pageSize } = parsePagination(req)
    const { data, count } = await supabaseAdmin
      .from(TABLES.workflow_versions)
      .select('*', { count: 'exact' })
      .eq('workflow_id', id)
      .order('created_at', { ascending: false })
      .range((page - 1) * pageSize, page * pageSize - 1)

    return ok(paginatedResponse(data || [], page, pageSize, count ?? 0))
  },
})

export const { GET } = handlers
