import { createHandlers, ok, badRequest, serverError } from '@/lib/api-handler'
import { supabaseAdmin } from '@/lib/db'
import { requestLogger } from '@/lib/logger'

const handlers = createHandlers({
  async GET(req, ctx) {
    const log = requestLogger(req, ctx)
    const url = new URL(req.url)
    const limit = Number(url.searchParams.get('limit') ?? 25)
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) return badRequest('limit must be between 1 and 100')
    const workflowId = url.searchParams.get('workflowId')
    let query = supabaseAdmin.from('virtual_office_runs')
      .select('id,workflow_id,workflow_version,trigger_type,status,current_node_id,error_code,error_message,attempt,created_by,started_at,finished_at,created_at')
      .eq('org_id', ctx.orgId).order('created_at', { ascending: false }).limit(limit)
    if (workflowId) query = query.eq('workflow_id', workflowId)
    if (ctx.role !== 'owner' && ctx.role !== 'admin') query = query.eq('created_by', ctx.userId)
    const { data, error } = await query
    if (error) {
      log.error({ error, workflowId }, 'Virtual Office run history lookup failed')
      return serverError('Could not load office run history')
    }
    return ok({ items: data ?? [], limit })
  },
})
export const { GET } = handlers
