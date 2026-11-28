import { createHandlers, ok, badRequest, serverError, requireOrgRole } from '@/lib/api-handler'
import { supabaseAdmin } from '@/lib/db'
import { requestLogger } from '@/lib/logger'

const handlers = createHandlers({
  async GET(req, ctx) {
    const denied = requireOrgRole(ctx, ['owner', 'admin', 'member'])
    if (denied) return denied
    const log = requestLogger(req, ctx)
    const url = new URL(req.url)
    const limit = Number(url.searchParams.get('limit') ?? 20)
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) return badRequest('limit must be between 1 and 100')
    const workflowId = url.searchParams.get('workflowId')
    let query = supabaseAdmin.from('virtual_office_notifications')
      .select('id,workflow_id,run_id,node_id,title,message,severity,created_at')
      .eq('org_id', ctx.orgId)
      .order('created_at', { ascending: false })
      .limit(limit)
    if (workflowId) query = query.eq('workflow_id', workflowId)
    const { data, error } = await query
    if (error) {
      log.error({ error, workflowId }, 'Virtual Office notification history lookup failed')
      return serverError('Could not load office notifications')
    }
    return ok({ items: data ?? [], limit })
  },
})
export const { GET } = handlers
