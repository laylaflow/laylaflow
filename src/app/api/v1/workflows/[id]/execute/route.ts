import { createHandlers, notFound, badRequest, created, verifyOrgAccess, rateLimited, serviceUnavailable } from '@/lib/api-handler'
import { startExecution, IdempotencyConflictError } from '@/services/execution-engine'
import { NextResponse } from 'next/server'
import { checkRateLimit } from '@/services/rate-limiter'
import { validateInput, ExecuteWorkflowSchema } from '@/lib/validations'
import { executionGate } from '@/lib/workflow-run-gate'
import { checkPlanLimit } from '@/lib/plan-limits'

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

    let body: unknown = {}
    try {
      body = await _req.json()
    } catch {
      body = {}
    }
    const parsed = validateInput(ExecuteWorkflowSchema, body)
    if ('error' in parsed) return badRequest(parsed.error)

    const id = params.id
    const workflow = await verifyOrgAccess('workflows' as import('@/lib/db').TableName, id, ctx.orgId)
    if (!workflow) return notFound('Workflow not found')

    const suppliedKey = _req.headers.get('idempotency-key')?.trim()
    if (suppliedKey && (suppliedKey.length > 200 || /[\r\n]/.test(suppliedKey))) {
      return badRequest('Idempotency-Key must be at most 200 characters and contain no line breaks')
    }

    // A signed-in user's manual Run is a test run and may run an inactive
    // workflow. API tokens and every other trigger type still require an
    // active workflow. An invalid workflow never runs. The refusal is returned
    // here with its real reason; an Error thrown from the engine would reach
    // the client only as a generic 500.
    const allowInactive = parsed.data.triggerType === 'manual' && !ctx.apiTokenId
    const gateFailure = executionGate({
      requireActive: true,
      allowInactive,
      isActive: Boolean(workflow.is_active),
      isValid: Boolean(workflow.is_valid),
    })
    if (gateFailure) return NextResponse.json({ success: false, error: gateFailure.message }, { status: gateFailure.status })

    // Plan-limits check (Commit 30). Strictly additive — runs BEFORE
    // startExecution, so the existing engine code is never modified.
    // Skip for API tokens that are flagged as system-level (webhook
    // triggers shouldn't be blocked by billing in the middle of the
    // night); only manual runs from the UI are checked here.
    if (!ctx.apiTokenId) {
      const planCheck = await checkPlanLimit(ctx.orgId)
      if (!planCheck.allowed) {
        return NextResponse.json({ success: false, error: planCheck.reason ?? 'Plan limit reached' }, { status: 402 })
      }
    }

    let executionId: string
    try {
      executionId = await startExecution({
      workflowId: id,
      projectId: workflow.project_id as string,
      userId: ctx.userId,
      triggeredBy: parsed.data.triggerType,
      triggerData: parsed.data.triggerData,
      timeoutMs: parsed.data.timeoutMs,
      requireActive: true,
      allowInactive,
      triggerIdempotencyKey: suppliedKey || undefined,
      })
    } catch (error) {
      if (error instanceof IdempotencyConflictError) {
        return NextResponse.json({ success: false, error: error.message }, { status: 409 })
      }
      throw error
    }

    return created({ executionId })
  },
})

export const { POST } = handlers
