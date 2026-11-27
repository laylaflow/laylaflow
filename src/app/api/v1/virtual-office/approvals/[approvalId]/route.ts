import { createHandlers, ok, badRequest, forbidden, notFound, serverError, requireOrgRole } from '@/lib/api-handler'
import { supabaseAdmin } from '@/lib/db'
import { requeue } from '@/services/queue-manager'
import { requestLogger } from '@/lib/logger'

const handlers = createHandlers({
  async POST(req, ctx, params) {
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied
    if (ctx.apiTokenId) return forbidden('Resolving office approvals requires an interactive user session')
    const log = requestLogger(req, ctx)
    let body: unknown
    try { body = await req.json() } catch { return badRequest('Invalid JSON body') }
    const decision = body && typeof body === 'object' ? (body as Record<string, unknown>).decision : null
    if (decision !== 'approved' && decision !== 'rejected') return badRequest('decision must be approved or rejected')

    const { data, error } = await supabaseAdmin.rpc('resolve_virtual_office_approval', {
      p_approval_id: params.approvalId,
      p_org_id: ctx.orgId,
      p_actor_user_id: ctx.userId,
      p_decision: decision,
    })
    if (error) {
      if (error.code === '40001') return badRequest('The office run is no longer waiting for this approval.')
      if (error.code === '22023') return badRequest('Invalid office approval request')
      log.error({ error, approvalId: params.approvalId }, 'Atomic office approval resolution failed')
      return serverError('Could not resolve office approval')
    }
    const approval = Array.isArray(data) ? data[0] : data
    if (!approval) return notFound('Pending office approval not found')

    if (decision === 'approved') {
      try {
        await requeue('virtual-office-executions', `office-${approval.run_id}`, { runId: approval.run_id, orgId: ctx.orgId })
      } catch (error) {
        // The persisted queued state is authoritative. Worker recovery republishes it.
        log.error({ error, approvalId: approval.approval_id, runId: approval.run_id }, 'Approved office run could not be requeued immediately')
        return ok({ approvalId: approval.approval_id, runId: approval.run_id, decision, recoveryPending: true })
      }
    }
    return ok({ approvalId: approval.approval_id, runId: approval.run_id, decision })
  },
})
export const { POST } = handlers
