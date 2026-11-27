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

    const { data: approval, error: approvalError } = await supabaseAdmin.from('virtual_office_approvals')
      .update({ status: decision, resolved_by: ctx.userId, resolved_at: new Date().toISOString() })
      .eq('id', params.approvalId).eq('org_id', ctx.orgId).eq('status', 'pending')
      .select('id,run_id,node_id,status').maybeSingle()
    if (approvalError) {
      log.error({ error: approvalError, approvalId: params.approvalId }, 'Office approval resolution failed')
      return serverError('Could not resolve office approval')
    }
    if (!approval) return notFound('Pending office approval not found')

    const nextRunStatus = decision === 'approved' ? 'queued' : 'failed'
    const { data: run, error: runError } = await supabaseAdmin.from('virtual_office_runs')
      .update({
        status: nextRunStatus,
        ...(decision === 'rejected' ? {
          error_code: 'OFFICE_APPROVAL_REJECTED',
          error_message: 'A required office approval was rejected.',
          finished_at: new Date().toISOString(),
        } : { error_code: null, error_message: null, finished_at: null }),
        lease_token: null, lease_expires_at: null, worker_id: null,
      })
      .eq('id', approval.run_id).eq('org_id', ctx.orgId).eq('status', 'waiting_approval')
      .select('id').maybeSingle()
    if (runError || !run) {
      log.error({ error: runError, approvalId: approval.id, runId: approval.run_id }, 'Office approval run transition failed')
      return serverError('Approval was recorded but the office run could not transition. Contact an administrator.')
    }

    if (decision === 'approved') {
      try {
        await requeue('virtual-office-executions', `office-${approval.run_id}`, { runId: approval.run_id, orgId: ctx.orgId })
      } catch (error) {
        log.error({ error, approvalId: approval.id, runId: approval.run_id }, 'Approved office run could not be requeued')
        return serverError('Approval was saved, but the office run will be recovered by the worker.')
      }
    } else {
      const { error: stepError } = await supabaseAdmin.from('virtual_office_run_steps').update({
        status: 'failed', error_code: 'OFFICE_APPROVAL_REJECTED',
        error_message: 'A required office approval was rejected.', finished_at: new Date().toISOString(),
      }).eq('run_id', approval.run_id).eq('node_id', approval.node_id).eq('status', 'waiting_approval')
      if (stepError) log.error({ error: stepError, approvalId: approval.id }, 'Office approval rejection step update failed')
    }
    return ok({ approvalId: approval.id, runId: approval.run_id, decision })
  },
})
export const { POST } = handlers
