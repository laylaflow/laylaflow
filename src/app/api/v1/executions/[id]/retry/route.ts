import { tokenMayUseWorkflow } from '@/services/token-workflow-allowlist'
import { createHandlers, ok, notFound, badRequest, verifyOrgAccess, forbidden } from '@/lib/api-handler'
import { startExecution } from '@/services/execution-engine'
import { readRunVariableOverrides } from '@/lib/workflow-variable-overrides'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { NextResponse } from 'next/server'
import { findUnsafeWorkflowRetryNode } from '@/services/execution-retry-policy'
import { decodeSensitiveField } from '@/services/data-encryption'
import { writeDomainAuditEvent, AUDIT_ACTIONS, AUDIT_RESOURCES } from '@/services/audit-domain-events'

const handlers = createHandlers({
  async POST(req, ctx, params) {
    const id = params.id
    const execution = await verifyOrgAccess(TABLES.executions, id, ctx.orgId)
    if (!(await tokenMayUseWorkflow(ctx, String(execution?.workflow_id ?? '')))) return forbidden('This API token is not allowed to use this workflow')
    if (!execution) return notFound('Execution not found')

    if (execution.status !== 'failed') {
      return badRequest('Only failed executions can be retried')
    }

    // Retry currently creates a fresh execution from the workflow start; it
    // does not resume from a checkpoint. Fail closed when the old run contains
    // a completed side-effect node or an ambiguous provider outcome, otherwise
    // a retry click could repeat a sent email/payment/HTTP mutation.
    const { data: priorNodesRaw, error: priorNodesError } = await supabaseAdmin
      .from(TABLES.node_executions)
      .select('node_type, status, input, error')
      .eq('execution_id', id)
    if (priorNodesError) throw priorNodesError
    // Node input/error are sealed at rest; decode before the retry-safety check.
    const priorNodes = (priorNodesRaw || []).map((node: Record<string, unknown>) => ({
      ...node,
      input: decodeSensitiveField('node_executions', 'input', node.input),
      error: decodeSensitiveField('node_executions', 'error', node.error),
    }))
    const unsafeCompletedNode = findUnsafeWorkflowRetryNode(priorNodes || [])
    if (unsafeCompletedNode) {
      await writeDomainAuditEvent(req, ctx, AUDIT_ACTIONS.EXECUTION_RETRY_BLOCKED, AUDIT_RESOURCES.EXECUTION, id, {
        reason: 'potential_duplicate_side_effect',
        nodeType: String(unsafeCompletedNode.node_type || 'unknown'),
      })
      return NextResponse.json({
        success: false,
        error: 'Automatic full-workflow retry is blocked because a previous node may already have performed an external side effect. Use Resume from failed step to continue without repeating completed steps, or reconcile the provider outcome first.',
        code: 'RETRY_MAY_DUPLICATE_SIDE_EFFECT',
      }, { status: 409 })
    }

    const suppliedKey = req.headers.get('idempotency-key')?.trim()
    if (suppliedKey && (suppliedKey.length > 200 || /[\r\n]/.test(suppliedKey))) {
      return badRequest('Idempotency-Key must be at most 200 characters and contain no line breaks')
    }
    // Stable default makes repeated clicks on the same failed execution converge.
    // A caller can provide a new key to explicitly request another retry attempt.
    const retryRequestKey = suppliedKey || `retry:${id}`
    const workflowDefinition = execution.workflow_definition as import('@/lib/types').WorkflowDefinition | null
    if (!workflowDefinition || !Array.isArray(workflowDefinition.nodes) || !Array.isArray(workflowDefinition.edges)) {
      return badRequest('The failed execution has no valid workflow snapshot and cannot be safely retried')
    }

    const newId = await startExecution({
      workflowId: execution.workflow_id as string,
      projectId: execution.project_id as string,
      userId: ctx.userId,
      triggeredBy: 'retry',
      triggerData: (decodeSensitiveField('executions', 'trigger_data', execution.trigger_data) as Record<string, unknown>) || {},
      variableOverrides: readRunVariableOverrides(workflowDefinition.variables, (decodeSensitiveField('executions', 'trigger_data', execution.trigger_data) as Record<string, unknown>) || {}),
      workflowDefinition,
      workflowVersion: typeof execution.workflow_version === 'number' ? execution.workflow_version : undefined,
      timeoutMs: typeof execution.timeout_ms === 'number' ? execution.timeout_ms : undefined,
      replayOf: id,
      retryRequestKey,
    })
    await writeDomainAuditEvent(req, ctx, AUDIT_ACTIONS.EXECUTION_RETRY_QUEUED, AUDIT_RESOURCES.EXECUTION, newId, {
      originalExecutionId: id,
      retryExecutionId: newId,
      source: 'execution_retry_api',
    })

    return ok({ executionId: newId })
  },
})

export const { POST } = handlers
