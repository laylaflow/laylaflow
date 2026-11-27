import { createHandlers, ok, badRequest, forbidden, notFound, serverError, requireOrgRole } from '@/lib/api-handler'
import { supabaseAdmin } from '@/lib/db'
import { requestLogger } from '@/lib/logger'

const handlers = createHandlers({
  async POST(_req, ctx, params) {
    const log = requestLogger(_req, ctx)
    if (ctx.apiTokenId) return forbidden('Office run cancellation requires an interactive user session')
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied

    const { data, error } = await supabaseAdmin.rpc('cancel_virtual_office_run', {
      p_run_id: params.runId,
      p_org_id: ctx.orgId,
    })
    if (error) {
      if (error.code === '22023') return badRequest('Invalid office run cancellation request')
      log.error({ error, runId: params.runId }, 'Atomic office run cancellation failed')
      return serverError('Could not cancel office run')
    }
    const cancelled = Array.isArray(data) ? data[0] : data
    if (!cancelled) {
      const { data: run, error: lookupError } = await supabaseAdmin.from('virtual_office_runs')
        .select('status').eq('id', params.runId).eq('org_id', ctx.orgId).maybeSingle()
      if (lookupError) {
        log.error({ error: lookupError, runId: params.runId }, 'Office run cancellation status lookup failed')
        return serverError('Could not confirm office run state')
      }
      if (!run) return notFound('Office run not found')
      return badRequest(`Office run cannot be cancelled from its current state: ${run.status}`)
    }
    return ok({ runId: cancelled.run_id, status: cancelled.status })
  },
})
export const { POST } = handlers
