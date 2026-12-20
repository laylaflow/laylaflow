import { tokenMayUseExecution } from '@/services/token-workflow-allowlist'
import { createHandlers, ok, badRequest, notFound, serverError, requireOrgRole, forbidden } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { requeue } from '@/services/queue-manager'
import { validateInput, ResolveApprovalSchema } from '@/lib/validations'
import logger from '@/lib/logger'
import { decideReviewerRule, otherReviewerExists } from '@/services/mcp-reviewers'
import { decodeSensitiveField } from '@/services/data-encryption'
import { readBoundedRequestJson } from '@/services/http-utils'
import { AUDIT_ACTIONS, AUDIT_RESOURCES, writeDomainAuditEvent } from '@/services/audit-domain-events'

const RUN_STARTER_MESSAGE = 'You started this run, so another owner or admin must approve it. You can still reject it.'

export const { PATCH } = createHandlers({
  async PATCH(req, ctx, params) {
    const { data: approvalMeta, error: approvalMetaError } = await supabaseAdmin.from(TABLES.human_approvals).select('requested_by,request_data,execution_id').eq('id', params.id).eq('org_id', ctx.orgId).maybeSingle()
    if (approvalMetaError) return serverError('Failed to load approval')
    if (!approvalMeta) return notFound('Approval not found')
    if (!(await tokenMayUseExecution(ctx, String(approvalMeta.execution_id)))) return forbidden('This API token is not allowed to decide approvals for this workflow')
    const requestDataMeta = approvalMeta.request_data && typeof approvalMeta.request_data === 'object' ? approvalMeta.request_data as Record<string, unknown> : {}
    const handoffMeta = requestDataMeta.manual_handoff && typeof requestDataMeta.manual_handoff === 'object' ? requestDataMeta.manual_handoff as Record<string, unknown> : {}
    const isManualHandoff = handoffMeta.type === 'social'
    const denied = requireOrgRole(ctx, isManualHandoff ? ['owner', 'admin', 'member'] : ['owner', 'admin'])
    if (denied) return denied

    let body: unknown
    try { body = await readBoundedRequestJson<Record<string, unknown>>(req, 16 * 1024) } catch { return badRequest('Invalid or oversized JSON body') }
    const parsed = validateInput(ResolveApprovalSchema, body)
    if ('error' in parsed) return badRequest(parsed.error)
    if (Buffer.byteLength(JSON.stringify(parsed.data.responseData), 'utf8') > 16 * 1024) {
      return badRequest('Approval response must not exceed 16 KiB')
    }

    // Different-reviewer rule: the person who started the run cannot approve it, unless they are the
    // only active owner or admin. Rejecting is always allowed. The database enforces it too (0072);
    // this check just gives a clear message first and fails closed.
    if (parsed.data.status === 'approved') {
      const existing = approvalMeta
      const requestData = existing.request_data && typeof existing.request_data === 'object' ? existing.request_data as Record<string, unknown> : {}
      const preview = requestData.preview_metadata && typeof requestData.preview_metadata === 'object' ? requestData.preview_metadata as Record<string, unknown> : null
      if (preview) {
        const editable = preview.editable_fields && typeof preview.editable_fields === 'object' ? preview.editable_fields as Record<string, unknown> : {}
        const constraints = preview.constraints && typeof preview.constraints === 'object' ? preview.constraints as Record<string, unknown> : {}
        const caption = parsed.data.responseData.caption
        const maxChars = Number(constraints.max_chars)
        if (typeof caption !== 'string' || !caption.trim()) return badRequest('Social post caption is required')
        if (!Number.isInteger(maxChars) || maxChars < 1 || caption.length > maxChars) return badRequest('Social post caption exceeds the platform character limit')
        if (typeof editable.caption !== 'string') return badRequest('Social preview metadata is invalid')
      }
      if (existing?.requested_by && String(existing.requested_by) === ctx.userId) {
        let others: boolean
        try { others = await otherReviewerExists(ctx.orgId, ctx.userId) } catch { return serverError('Failed to check reviewers') }
        const verdict = decideReviewerRule({ requestedBy: String(existing.requested_by), reviewerId: ctx.userId, otherReviewerExists: others })
        if (!verdict.allowed) return forbidden(RUN_STARTER_MESSAGE)
      }
    }

    // Revision loop: the engine records, at pause time, whether this approval
    // node carries a rejected edge and with what revision cap. A rejection
    // then resumes the run (the RPC re-opens the loop under the cap) instead
    // of cancelling it.
    const rejectedLoopMeta = requestDataMeta.rejected_loop && typeof requestDataMeta.rejected_loop === 'object'
      ? requestDataMeta.rejected_loop as Record<string, unknown>
      : null
    const loopMaxIterations = rejectedLoopMeta ? Number(rejectedLoopMeta.maxIterations) : NaN
    const rpcParams: Record<string, unknown> = {
      p_approval_id: params.id,
      p_org_id: ctx.orgId,
      p_approver_id: ctx.userId,
      p_status: parsed.data.status,
      p_response_data: parsed.data.responseData,
    }
    if (rejectedLoopMeta && Number.isFinite(loopMaxIterations) && loopMaxIterations >= 1) {
      rpcParams.p_max_iterations = Math.trunc(loopMaxIterations)
      rpcParams.p_allow_rejected_loop = true
    }
    const { data: resolution, error } = await supabaseAdmin.rpc('resolve_human_approval', rpcParams)
    if (error) {
      logger.error({ error, approvalId: params.id, orgId: ctx.orgId }, 'Transactional approval resolution failed')
      return serverError('Failed to resolve approval')
    }
    if (!resolution || typeof resolution !== 'object') return serverError('Approval resolution returned an invalid result')

    const result = resolution as Record<string, unknown>
    if (typeof result.error === 'string') {
      switch (result.error) {
        case 'different_reviewer_required': return forbidden(RUN_STARTER_MESSAGE)
        case 'approver_not_authorized': return forbidden('Your organization membership or role no longer permits this approval.')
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

    // Structured decision audit; the generic API route row is suppressed.
    // Audit failure follows the platform convention and cannot undo the decision.
    await writeDomainAuditEvent(
      req, ctx, AUDIT_ACTIONS.APPROVAL_DECIDED, AUDIT_RESOURCES.APPROVAL,
      String(approval.id || params.id),
      { executionId: String(execution.id), nodeId: String(approval.node_id || ''), decision: parsed.data.status, resumed: shouldResume },
    )

    if (!shouldResume) return ok({ approval, executionStatus: 'cancelled', resumed: false })
    const executionId = String(execution.id)
    try {
      // The RPC returns the raw executions row; its trigger_data is sealed at rest.
      const resumedTriggerData = decodeSensitiveField('executions', 'trigger_data', execution.trigger_data)
      await requeue('executions', executionId, {
        executionId,
        workflowId: String(execution.workflow_id),
        projectId: String(execution.project_id),
        userId: execution.created_by ? String(execution.created_by) : undefined,
        triggeredBy: 'approval_resume',
        triggerData: (resumedTriggerData && typeof resumedTriggerData === 'object')
          ? resumedTriggerData as Record<string, unknown>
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
