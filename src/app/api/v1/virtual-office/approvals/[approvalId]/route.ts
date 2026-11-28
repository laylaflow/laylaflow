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
    const payload = body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : {}
    const decision = typeof payload.decision === 'string' ? payload.decision : null
    if (decision !== 'approved' && decision !== 'rejected' && decision !== 'sent_back') {
      return badRequest('decision must be approved, rejected or sent_back')
    }
    const feedback = typeof payload.feedback === 'string' ? payload.feedback.trim() : ''
    if (decision === 'sent_back' && (feedback.length < 1 || feedback.length > 4000)) {
      return badRequest('sent_back requires feedback of 1-4000 characters')
    }

    const { data, error } = await supabaseAdmin.rpc('resolve_virtual_office_approval', {
      p_approval_id: params.approvalId,
      p_org_id: ctx.orgId,
      p_actor_user_id: ctx.userId,
      p_decision: decision,
      ...(decision === 'sent_back' ? { p_feedback: feedback } : {}),
    })
    if (error) {
      if (error.code === '40001') return badRequest('The office run is no longer waiting for this approval.')
      if (error.code === '22023') return badRequest('Invalid office approval request')
      log.error({ error, approvalId: params.approvalId }, 'Atomic office approval resolution failed')
      return serverError('Could not resolve office approval')
    }
    const approval = Array.isArray(data) ? data[0] : data
    if (!approval) return notFound('Pending office approval not found')

    if (decision === 'approved' || decision === 'sent_back') {
      try {
        await requeue('virtual-office-executions', `office-${approval.run_id}`, { runId: approval.run_id, orgId: ctx.orgId })
      } catch (error) {
        // The persisted queued state is authoritative. Worker recovery republishes it.
        log.error({ error, approvalId: approval.approval_id, runId: approval.run_id }, `Office run could not be requeued immediately after ${decision}`)
        return ok({ approvalId: approval.approval_id, runId: approval.run_id, decision, recoveryPending: true })
      }
    }
    return ok({ approvalId: approval.approval_id, runId: approval.run_id, decision })
  },
})
export const { POST } = handlers
