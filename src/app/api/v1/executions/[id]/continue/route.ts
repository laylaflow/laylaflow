import { tokenMayUseWorkflow } from '@/services/token-workflow-allowlist'
import { createHandlers, ok, badRequest, notFound, serverError, requireOrgRole, verifyOrgAccess, forbidden } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { requeue } from '@/services/queue-manager'
import { decodeSensitiveField } from '@/services/data-encryption'
import logger from '@/lib/logger'

/**
 * POST /api/v1/executions/{id}/continue — release a debug run parked at a
 * breakpoint.
 *
 * The transactional RPC flips the waiting execution back to 'pending', settles
 * the paused node row (BREAKPOINT_RESUMED — checkpoint replay ignores it, so
 * the step runs fresh) and the route re-queues the same execution for the
 * worker, keeping the debug marker so further breakpoints in this run still
 * pause. The durable DB transition wins over queue publication: if the queue
 * is unreachable, the pending-execution recovery sweep republishes the job.
 */
const handlers = createHandlers({
  async POST(_req, ctx, params) {
    const denial = requireOrgRole(ctx, ['owner', 'admin', 'member']); if (denial) return denial
    const id = params.id
    const execution = await verifyOrgAccess(TABLES.executions, id, ctx.orgId)
    if (!(await tokenMayUseWorkflow(ctx, String(execution?.workflow_id ?? '')))) return forbidden('This API token is not allowed to use this workflow')
    if (!execution) return notFound('Execution not found')
    if (execution.status !== 'waiting' || execution.wait_kind !== 'breakpoint') {
      return badRequest('This run is not paused at a breakpoint')
    }
    const nodeId = typeof execution.current_node_id === 'string' ? execution.current_node_id : ''
    if (!nodeId) return badRequest('This run has no breakpoint node recorded')

    const { data: resumed, error } = await supabaseAdmin.rpc('resume_execution_from_breakpoint', {
      p_execution_id: id,
      p_node_id: nodeId,
      p_org_id: ctx.orgId,
    })
    if (error) {
      logger.error({ error, executionId: id, orgId: ctx.orgId }, 'Transactional breakpoint release failed')
      return serverError('Failed to release the breakpoint')
    }
    if (!resumed || typeof resumed !== 'object') return serverError('Breakpoint release returned an invalid result')

    const result = resumed as Record<string, unknown>
    if (typeof result.error === 'string') {
      switch (result.error) {
        case 'execution_not_found': return notFound('Execution not found')
        case 'execution_not_waiting':
        case 'breakpoint_node_not_waiting': return badRequest('This run is no longer paused at a breakpoint')
        case 'organization_scope_mismatch': return notFound('Execution not found')
        default: return badRequest('The breakpoint could not be released')
      }
    }

    const executionInfo = result.execution as Record<string, unknown> | undefined
    if (!executionInfo || result.should_resume !== true) return serverError('Breakpoint release result is incomplete')

    try {
      // The RPC returns the raw executions row; its trigger_data is sealed at rest.
      const resumedTriggerData = decodeSensitiveField('executions', 'trigger_data', executionInfo.trigger_data)
      await requeue('executions', id, {
        executionId: id,
        workflowId: String(executionInfo.workflow_id),
        projectId: String(executionInfo.project_id),
        userId: executionInfo.created_by ? String(executionInfo.created_by) : undefined,
        triggeredBy: 'breakpoint_resume',
        triggerData: (resumedTriggerData && typeof resumedTriggerData === 'object')
          ? resumedTriggerData as Record<string, unknown>
          : {},
        timeoutMs: typeof executionInfo.timeout_ms === 'number' ? executionInfo.timeout_ms : undefined,
      })
      return ok({ executionStatus: 'pending', resumed: true })
    } catch (queueError) {
      // The DB transition is durable. The pending-execution recovery worker
      // republishes the job; do not roll back or tell the user it failed.
      logger.warn({ queueError, executionId: id }, 'Breakpoint released; execution resume deferred to recovery')
      return ok({ executionStatus: 'pending', resumed: false, resumePendingRecovery: true }, 202)
    }
  },
})

export const { POST } = handlers
