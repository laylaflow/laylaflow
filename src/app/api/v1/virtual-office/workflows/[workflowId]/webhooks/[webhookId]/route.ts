import { createHandlers, ok, badRequest, forbidden, notFound, serverError, requireOrgRole } from '@/lib/api-handler'
import { supabaseAdmin } from '@/lib/db'
import { readBoundedRequestJson } from '@/services/http-utils'
import { requestLogger } from '@/lib/logger'

const handlers = createHandlers({
  async PATCH(req, ctx, params) {
    const log = requestLogger(req, ctx)
    if (ctx.apiTokenId) return forbidden('Office webhook changes require an interactive user session')
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied
    let body: unknown
    try { body = await readBoundedRequestJson(req, 8 * 1024) }
    catch { return badRequest('Invalid or oversized JSON body') }
    if (!body || typeof body !== 'object' || Array.isArray(body)
      || typeof (body as Record<string, unknown>).isActive !== 'boolean') {
      return badRequest('isActive must be a boolean')
    }

    const { data, error } = await supabaseAdmin.from('virtual_office_webhooks')
      .update({ is_active: (body as { isActive: boolean }).isActive })
      .eq('id', params.webhookId)
      .eq('workflow_id', params.workflowId)
      .eq('org_id', ctx.orgId)
      .select('id,name,workflow_id,is_active,trigger_count,last_triggered_at,created_at')
      .maybeSingle()

    if (error) {
      log.error({ error, webhookId: params.webhookId, workflowId: params.workflowId }, 'Virtual Office webhook state update failed')
      return serverError('Could not update office webhook')
    }
    if (!data) return notFound('Office webhook not found')
    return ok(data)
  },
})
export const { PATCH } = handlers
