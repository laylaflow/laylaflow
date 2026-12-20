import { tokenMayUseWorkflow } from '@/services/token-workflow-allowlist'
import { createHandlers, notFound, badRequest, created, verifyOrgAccess, rateLimited, serviceUnavailable, forbidden } from '@/lib/api-handler'
import { startExecution, IdempotencyConflictError, ExecutionDisabledError } from '@/services/execution-engine'
import { NextResponse } from 'next/server'
import { checkRateLimit } from '@/services/rate-limiter'
import { validateInput, ExecuteWorkflowSchema } from '@/lib/validations'
import { executionGate } from '@/lib/workflow-run-gate'
import { checkPlanLimit } from '@/lib/plan-limits'
import { TEST_MODELS_MARKER } from '@/lib/ai-tier-constants'
import { DEBUG_RUN_MARKER } from '@/services/execution-breakpoints'
import { readBoundedRequestJson, RequestBodyTooLargeError } from '@/services/http-utils'
import { validateVariableOverrides } from '@/lib/workflow-variable-overrides'
import { supabaseAdmin, TABLES } from '@/lib/db'

// Execution-specific rate limit: 20 executions per minute per user
const EXEC_LIMIT = parseInt(process.env.EXEC_RATE_LIMIT_PER_MIN || '20', 10)
const EXEC_WINDOW_MS = 60000

const handlers = createHandlers({
  async POST(_req, ctx, params) {
    // C5: Separate execution-specific rate limit
    try {
      const execRate = await checkRateLimit(`exec:${ctx.userId}`, EXEC_LIMIT, EXEC_WINDOW_MS)
      if (!execRate.allowed) {
        return rateLimited(Math.ceil((execRate.resetAt - Date.now()) / 1000))
      }
    } catch {
      return serviceUnavailable('Execution rate limiter unavailable')
    }

    let body: Record<string, unknown>
    try {
      body = await readBoundedRequestJson(_req, 1024 * 1024)
    } catch (error) {
      if (error instanceof RequestBodyTooLargeError) {
        return NextResponse.json({ success: false, error: 'Request body exceeds the 1 MiB limit' }, { status: 413 })
      }
      return badRequest('Invalid JSON request body')
    }
    const parsed = validateInput(ExecuteWorkflowSchema, body)
    if ('error' in parsed) return badRequest(parsed.error)

    const id = params.id
    const workflow = await verifyOrgAccess('workflows' as import('@/lib/db').TableName, id, ctx.orgId)
    if (!(await tokenMayUseWorkflow(ctx, id))) return forbidden('This API token is not allowed to use this workflow')
    if (!workflow) return notFound('Workflow not found')

    const suppliedKey = _req.headers.get('idempotency-key')?.trim()
    if (suppliedKey && (suppliedKey.length > 200 || /[\r\n]/.test(suppliedKey))) {
      return badRequest('Idempotency-Key must be at most 200 characters and contain no line breaks')
    }

    // A signed-in user's manual Run is a test run against the draft and may
    // run an inactive workflow. API tokens are production runs: they serve
    // the published snapshot and require an active workflow. The refusal is
    // returned here with its real reason; an Error thrown from the engine
    // would reach the client only as a generic 500.
    const allowInactive = parsed.data.triggerType === 'manual' && !ctx.apiTokenId
    const gateFailure = executionGate({
      requireActive: true,
      allowInactive,
      isActive: Boolean(workflow.is_active),
      isValid: Boolean(workflow.is_valid),
    })
    if (gateFailure) return NextResponse.json({ success: false, error: gateFailure.message }, { status: gateFailure.status })

    // Plan-limits check. Runs for every caller, API tokens included, so a token cannot be used to
    // go past the monthly cap. Webhook and schedule runs are checked where they start.
    const planCheck = await checkPlanLimit(ctx.orgId)
    if (!planCheck.allowed) {
      return NextResponse.json({ success: false, error: planCheck.reason ?? 'Plan limit reached' }, { status: 402 })
    }

    // Per-run variable overrides are checked against the definition this run will execute: the draft for a
    // manual Run, the published snapshot for API-token runs. Errors name the variable, never its value.
    let variableOverrides: Record<string, unknown> | undefined
    if (parsed.data.variableOverrides !== undefined) {
      let runDefinition: unknown = workflow.definition
      if (!allowInactive) {
        const { data: published, error: publishedError } = await supabaseAdmin
          .from(TABLES.workflows)
          .select('published_definition')
          .eq('id', id)
          .eq('project_id', workflow.project_id as string)
          .maybeSingle()
        // Do not validate production overrides against the draft if the
        // published snapshot could not be read. The engine serves the
        // published definition for API-token runs, so validation must use
        // that exact source or fail closed.
        if (publishedError) return serviceUnavailable('Published workflow definition is temporarily unavailable')
        runDefinition = published?.published_definition ?? workflow.definition
      }
      const declared = (runDefinition as { variables?: unknown } | null)?.variables
      const checked = validateVariableOverrides(declared, parsed.data.variableOverrides)
      if (!checked.ok) return badRequest(checked.error)
      variableOverrides = checked.values
    }

    // Cheaper-model test runs are for a signed-in user's manual Run. A caller can never supply the marker through trigger data.
    const { [TEST_MODELS_MARKER]: _ignored, [DEBUG_RUN_MARKER]: _ignoredDebug, ...callerTriggerData } = parsed.data.triggerData
    const testModels = parsed.data.testModels === true && allowInactive
    if (parsed.data.testModels === true && !allowInactive) return badRequest('Test models can only be used for a manual run from the app')

    let executionId: string
    try {
      executionId = await startExecution({
      workflowId: id,
      projectId: workflow.project_id as string,
      userId: ctx.userId,
      triggeredBy: parsed.data.triggerType,
      variableOverrides,
      triggerData: {
        ...callerTriggerData,
        ...(testModels ? { [TEST_MODELS_MARKER]: true } : {}),
        // A manual Run from the app is a debug run: it serves the draft and
        // pauses at breakpoints. API-token runs, webhooks, schedules and
        // events are production runs and never carry the debug marker.
        ...(allowInactive ? { [DEBUG_RUN_MARKER]: true } : {}),
      },
      timeoutMs: parsed.data.timeoutMs,
      requireActive: true,
      allowInactive,
      // Manual runs test the draft; API-token runs serve the published
      // snapshot (draft / publish model, migration 0226).
      definitionSource: allowInactive ? 'draft' : 'published',
      triggerIdempotencyKey: suppliedKey || undefined,
      })
    } catch (error) {
      if (error instanceof IdempotencyConflictError) {
        return NextResponse.json({ success: false, error: error.message }, { status: 409 })
      }
      if (error instanceof ExecutionDisabledError) {
        return NextResponse.json({ success: false, error: error.message }, { status: 403 })
      }
      throw error
    }

    return created({ executionId })
  },
})

export const { POST } = handlers
