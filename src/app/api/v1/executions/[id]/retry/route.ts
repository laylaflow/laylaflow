import { createHandlers, ok, notFound, badRequest, verifyOrgAccess, AuthContext } from '@/lib/api-handler'
import { startExecution } from '@/services/execution-engine'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { NextResponse } from 'next/server'

const handlers = createHandlers({
  async POST(req, ctx, params) {
    const id = params.id
    const execution = await verifyOrgAccess(TABLES.executions, id, ctx.orgId)
    if (!execution) return notFound('Execution not found')

    if (execution.status !== 'failed') {
      return badRequest('Only failed executions can be retried')
    }

    // Retry currently creates a fresh execution from the workflow start; it
    // does not resume from a checkpoint. Fail closed when the old run contains
    // a completed side-effect node or an ambiguous provider outcome, otherwise
    // a retry click could repeat a sent email/payment/HTTP mutation.
    const { data: priorNodes, error: priorNodesError } = await supabaseAdmin
      .from(TABLES.node_executions)
      .select('node_type, status, input, error')
      .eq('execution_id', id)
    if (priorNodesError) throw priorNodesError
    const safeCompletedTypes = new Set([
      'manual_trigger', 'webhook_trigger', 'set_variable', 'formula', 'condition',
      'filter', 'delay', 'merge', 'split', 'loop', 'wait', 'transform', 'trigger',
    ])
    const unsafeCompletedNode = (priorNodes || []).find((node: Record<string, unknown>) => {
      if (node.status === 'success' || node.status === 'completed') {
        const nodeType = String(node.node_type || '')
        if (nodeType === 'http_request') {
          const input = node.input && typeof node.input === 'object' ? node.input as Record<string, unknown> : {}
          return !['GET', 'HEAD', 'OPTIONS'].includes(String(input.method || input.httpMethod || 'GET').toUpperCase())
        }
        return !safeCompletedTypes.has(nodeType)
      }
      const error = node.error && typeof node.error === 'object' ? node.error as Record<string, unknown> : {}
      return error.code === 'EXECUTION_OUTCOME_UNKNOWN' || error.code === 'PROVIDER_OUTCOME_UNKNOWN' || error.code === 'WORKER_CRASH_DURING_NODE'
        || error.outcome === 'unknown'
    })
    if (unsafeCompletedNode) {
      return NextResponse.json({
        success: false,
        error: 'Automatic full-workflow retry is blocked because a previous node may already have performed an external side effect. Reconcile the provider outcome first; checkpoint-aware resume is required to continue safely.',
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
      triggerData: (execution.trigger_data as Record<string, unknown>) || {},
      workflowDefinition,
      workflowVersion: typeof execution.workflow_version === 'number' ? execution.workflow_version : undefined,
      replayOf: id,
      retryRequestKey,
    })

    return ok({ executionId: newId })
  },
})

export const { POST } = handlers
