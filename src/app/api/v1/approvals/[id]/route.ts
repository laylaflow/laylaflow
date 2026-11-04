import { createHandlers, ok, badRequest, notFound, serverError, requireOrgRole } from '@/lib/api-handler'
import { supabaseAdmin } from '@/lib/db'
import { requeue } from '@/services/queue-manager'
import { validateInput, ResolveApprovalSchema } from '@/lib/validations'
import logger from '@/lib/logger'

export const { PATCH } = createHandlers({
  async PATCH(req, ctx, params) {
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied

    let body: unknown
    try { body = await req.json() } catch { return badRequest('Invalid JSON body') }
    const parsed = validateInput(ResolveApprovalSchema, body)
    if ('error' in parsed) return badRequest(parsed.error)
    if (Buffer.byteLength(JSON.stringify(parsed.data.responseData), 'utf8') > 16 * 1024) {
      return badRequest('Approval response must not exceed 16 KiB')
    }

    const { data: resolution, error } = await supabaseAdmin.rpc('resolve_human_approval', {
      p_approval_id: params.id,
      p_org_id: ctx.orgId,
      p_approver_id: ctx.userId,
      p_status: parsed.data.status,
      p_response_data: parsed.data.responseData,
    })
    if (error) {
      logger.error({ error, approvalId: params.id, orgId: ctx.orgId }, 'Transactional approval resolution failed')
      return serverError('Failed to resolve approval')
    }
    if (!resolution || typeof resolution !== 'object') return serverError('Approval resolution returned an invalid result')

    const result = resolution as Record<string, unknown>
    if (typeof result.error === 'string') {
      switch (result.error) {
        case 'approval_not_found': return notFound('Approval not found')
        case 'execution_not_found': return notFound('Approval not found')
        case 'approval_not_pending': return badRequest('Approval is no longer pending')
        case 'approval_expired': return badRequest('Approval has expired and cannot be approved')
        case 'execution_not_waiting':
        case 'approval_node_not_waiting': return badRequest('The workflow is no longer waiting for this approval')
        case 'organization_scope_mismatch': return notFound('Approval not found')
        case 'response_too_large': return badRequest('Approval response must not exceed 16 KiB')
        case 'execution_context_too_large': return badRequest('Approval response would exceed the execution context limit')
        default: return badRequest('Approval could not be resolved')
      }
    }

    const approval = result.approval as Record<string, unknown> | undefined
    const execution = result.execution as Record<string, unknown> | undefined
    const shouldResume = result.should_resume === true
    if (!approval || !execution) return serverError('Approval resolution result is incomplete')

    if (!shouldResume) return ok({ approval, executionStatus: 'cancelled', resumed: false })

    const executionId = String(execution.id)
    try {
      await requeue('executions', executionId, {
        executionId,
        workflowId: String(execution.workflow_id),
        projectId: String(execution.project_id),
        userId: execution.created_by ? String(execution.created_by) : undefined,
        triggeredBy: 'approval_resume',
        triggerData: (execution.trigger_data && typeof execution.trigger_data === 'object')
          ? execution.trigger_data as Record<string, unknown>
          : {},
        timeoutMs: 300000,
      })
      return ok({ approval, executionStatus: 'pending', resumed: true })
    } catch (queueError) {
      // The DB transition is durable. The pending-execution recovery worker
      // republishes the job; do not roll back or tell the reviewer it failed.
      logger.error({ queueError, approvalId: params.id, executionId }, 'Approval saved; execution resume deferred to recovery')
      return ok({ approval, executionStatus: 'pending', resumed: false, resumePendingRecovery: true }, 202)
    }
  },
})
