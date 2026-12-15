import { tokenMayUseWorkflow } from '@/services/token-workflow-allowlist'
import { NextResponse } from 'next/server'
import { createHandlers, ok, notFound, badRequest, serverError, verifyOrgAccess, requireOrgRole, forbidden } from '@/lib/api-handler'
import { startExecution } from '@/services/execution-engine'
import { readRunVariableOverrides } from '@/lib/workflow-variable-overrides'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { carriedStepIds, findChangedCarriedSteps, findUnknownOutcomeStep } from '@/services/execution-resume'
import { decodeSensitiveField } from '@/services/data-encryption'
import logger from '@/lib/logger'
import type { WorkflowDefinition } from '@/lib/types'

function isDefinition(value: unknown): value is WorkflowDefinition {
  return !!value && typeof value === 'object' && Array.isArray((value as WorkflowDefinition).nodes) && Array.isArray((value as WorkflowDefinition).edges)
}

/**
 * Continue a failed run from the step that failed. Starts a new run that keeps the
 * results of every step that already succeeded, so nothing that was sent is sent again.
 */
const handlers = createHandlers({
  async POST(req, ctx, params) {
    const denial = requireOrgRole(ctx, ['owner', 'admin', 'member']); if (denial) return denial
    const id = params.id
    const execution = await verifyOrgAccess(TABLES.executions, id, ctx.orgId)
    if (!(await tokenMayUseWorkflow(ctx, String(execution?.workflow_id ?? '')))) return forbidden('This API token is not allowed to use this workflow')
    if (!execution) return notFound('Execution not found')
    if (execution.status !== 'failed') return badRequest('Only failed executions can be resumed')

    const { data: rows, error: rowsError } = await supabaseAdmin
      .from(TABLES.node_executions)
      .select('node_id, node_type, input, status, error')
      .eq('execution_id', id)
    if (rowsError) return serverError('Failed to read the failed run')
    // Node error objects are sealed at rest; decode before the outcome checks.
    const steps = (rows || []).map((row: Record<string, unknown>) => ({
      ...row,
      input: decodeSensitiveField('node_executions', 'input', row.input),
      error: decodeSensitiveField('node_executions', 'error', row.error),
    }))

    if (findUnknownOutcomeStep(steps)) {
      return NextResponse.json({
        success: false,
        error: 'A step in this run may already have acted on an outside service and its outcome is unknown. Check the result with the provider first, then run the workflow again from the start.',
        code: 'RESUME_OUTCOME_UNKNOWN',
      }, { status: 409 })
    }

    const snapshot = execution.workflow_definition
    if (!isDefinition(snapshot)) return badRequest('The failed run has no valid workflow snapshot and cannot be resumed')

    // Production continuation: the run re-serves the published snapshot, so
    // a draft fix must be published first — the canvas's publish badge
    // tracks exactly this. The guard below compares the published snapshot
    // against the failed run's, so carried results only get reused when the
    // published workflow still matches them.
    const { data: workflow, error: workflowError } = await supabaseAdmin
      .from(TABLES.workflows)
      .select('definition, version, published_definition, published_version')
      .eq('id', execution.workflow_id as string)
      .eq('project_id', execution.project_id as string)
      .maybeSingle()
    if (workflowError) return serverError('Failed to read the workflow')
    const resumeDefinition = (workflow?.published_definition ?? workflow?.definition) as import('@/lib/types').WorkflowDefinition | undefined
    if (!workflow || !isDefinition(resumeDefinition)) return badRequest('The workflow no longer exists and the run cannot be resumed')

    const changed = findChangedCarriedSteps(snapshot, resumeDefinition, carriedStepIds(steps))
    if (changed.length) {
      return NextResponse.json({
        success: false,
        error: `These steps already ran in the failed run and have since changed: ${changed.slice(0, 5).join(', ')}${changed.length > 5 ? ` and ${changed.length - 5} more` : ''}. Resuming would reuse results that no longer match them. Change only the failed step or later steps, or run the workflow again from the start.`,
        code: 'RESUME_COMPLETED_STEPS_CHANGED',
      }, { status: 409 })
    }

    const suppliedKey = req.headers.get('idempotency-key')?.trim()
    if (suppliedKey && (suppliedKey.length > 200 || /[\r\n]/.test(suppliedKey))) return badRequest('Idempotency-Key must be at most 200 characters and contain no line breaks')

    try {
      const newId = await startExecution({
        workflowId: execution.workflow_id as string,
        projectId: execution.project_id as string,
        userId: ctx.userId,
        triggeredBy: 'retry',
        triggerData: (decodeSensitiveField('executions', 'trigger_data', execution.trigger_data) as Record<string, unknown>) || {},
        variableOverrides: readRunVariableOverrides((resumeDefinition as import('@/lib/types').WorkflowDefinition).variables, (decodeSensitiveField('executions', 'trigger_data', execution.trigger_data) as Record<string, unknown>) || {}),
        workflowDefinition: resumeDefinition as import('@/lib/types').WorkflowDefinition,
        workflowVersion: typeof (workflow.published_version ?? workflow.version) === 'number' ? Number(workflow.published_version ?? workflow.version) : undefined,
        timeoutMs: typeof execution.timeout_ms === 'number' ? execution.timeout_ms : undefined,
        replayOf: id,
        resumeFrom: id,
        retryRequestKey: suppliedKey || `resume:${id}`,
      })
      return ok({ executionId: newId, carriedSteps: carriedStepIds(steps).length })
    } catch (error) {
      // Engine validation errors quote internal definition details; log them
      // server-side and give the client a fixed message (info-leak allowlist
      // pattern, see organizations/members/route.ts).
      const message = error instanceof Error ? error.message : ''
      if (message.startsWith('Workflow validation failed') || message.includes('not valid') || message.startsWith('Invalid')) {
        logger.error({ err: error, executionId: id }, 'Execution resume rejected by workflow validation')
        return badRequest('Workflow validation failed')
      }
      return serverError('Failed to resume the execution')
    }
  },
})

export const { POST } = handlers
