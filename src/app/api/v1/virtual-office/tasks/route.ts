import { createHandlers, ok, badRequest, forbidden, serverError, requireOrgRole } from '@/lib/api-handler'
import { supabaseAdmin } from '@/lib/db'
import { requestLogger } from '@/lib/logger'

const handlers = createHandlers({
  async GET(req, ctx) {
    const denied = requireOrgRole(ctx, ['owner', 'admin', 'member'])
    if (denied) return denied
    const log = requestLogger(req, ctx)
    const url = new URL(req.url)
    const rawLimit = Number(url.searchParams.get('limit') ?? 100)
    if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > 100) return badRequest('limit must be between 1 and 100')

    const requestedAssignee = url.searchParams.get('assigneeUserId')
    const workflowId = url.searchParams.get('workflowId')
    let query = supabaseAdmin.from('virtual_office_tasks')
      .select('id,workflow_id,run_id,node_id,assignee_user_id,title,description,status,result,created_by,completed_at,created_at,updated_at')
      .eq('org_id', ctx.orgId)
      .order('created_at', { ascending: false })
      .limit(rawLimit)

    if (ctx.role === 'owner' || ctx.role === 'admin') {
      if (requestedAssignee) query = query.eq('assignee_user_id', requestedAssignee)
    } else {
      query = query.eq('assignee_user_id', ctx.userId)
    }
    if (workflowId) query = query.eq('workflow_id', workflowId)

    const { data: tasks, error } = await query
    if (error) {
      log.error({ error, orgId: ctx.orgId }, 'Virtual Office assigned-work inbox lookup failed')
      return serverError('Could not load assigned office tasks')
    }
    return ok({ items: tasks || [], count: (tasks || []).length })
  },
})

export const { GET } = handlers
