import { tokenMayUseWorkflow } from '@/services/token-workflow-allowlist'
import { NextResponse } from 'next/server'
import { createHandlers, ok, notFound, badRequest, serverError, verifyOrgAccess, requireOrgRole, forbidden } from '@/lib/api-handler'
import { replayExecutionFromStep } from '@/services/execution-engine'
import { TABLES } from '@/lib/db'
import { readBoundedRequestJson } from '@/services/http-utils'

/**
 * POST /api/v1/executions/:id/replay-step
 *
 * Run a failed (or timed-out) execution again starting from a chosen step.
 * Results of the chosen step's already-completed upstream steps are carried
 * over (never re-run, no repeated side effects there); the chosen step and
 * everything after it execute again, against the workflow as saved now.
 *
 * Body:
 *   { fromNodeId: "node-1", confirmSideEffects: true }
 *
 * The explicit confirmation is required because the run re-executes the
 * chosen step onward, which can repeat external actions (emails, payments,
 * HTTP writes). Idempotent per (execution, step): retrying the same request
 * returns the run created first instead of starting another one.
 */
const handlers = createHandlers({
  async POST(req, ctx, params) {
    const denial = requireOrgRole(ctx, ['owner', 'admin', 'member']); if (denial) return denial
    const id = params.id
    const execution = await verifyOrgAccess(TABLES.executions, id, ctx.orgId)
    if (!(await tokenMayUseWorkflow(ctx, String(execution?.workflow_id ?? '')))) return forbidden('This API token is not allowed to use this workflow')
    if (!execution) return notFound('Execution not found')

    let record: Record<string, unknown>
    try { record = await readBoundedRequestJson(req, 4096) }
    catch { return badRequest('Replay-step request must be a valid JSON object no larger than 4 KB') }
    const fromNodeId = typeof record.fromNodeId === 'string' ? record.fromNodeId.trim() : ''
    if (!fromNodeId) return badRequest('fromNodeId is required')
    if (fromNodeId.length > 200) return badRequest('fromNodeId is too long')
    if (record.confirmSideEffects !== true) {
      return badRequest('Explicit confirmation is required because replaying from a step re-runs that step and everything after it, which may repeat external side effects')
    }

    try {
      const newId = await replayExecutionFromStep(id, ctx.userId, fromNodeId, { confirmSideEffects: true })
      return ok({ executionId: newId, fromNodeId })
    } catch (error) {
      // Engine validation errors quote internal definition details; log them
      // server-side and give the client a fixed message (info-leak allowlist
      // pattern, see workflows/[id]/resume/route.ts).
      const message = error instanceof Error ? error.message : ''
      if (message.includes('would repeat an external action already confirmed successful')) {
        return NextResponse.json({ success: false, error: message, code: 'REPLAY_RECONCILED_SIDE_EFFECT' }, { status: 409 })
      }
      if (message.includes('outcome is unknown')) {
        return NextResponse.json({ success: false, error: message, code: 'REPLAY_OUTCOME_UNKNOWN' }, { status: 409 })
      }
      if (message.includes('carried steps have since changed')) {
        return NextResponse.json({ success: false, error: message, code: 'REPLAY_CARRIED_STEPS_CHANGED' }, { status: 409 })
      }
      if (message.includes('Only failed or timed-out executions')) {
        return NextResponse.json({ success: false, error: message, code: 'REPLAY_SOURCE_NOT_FAILED' }, { status: 409 })
      }
      const known = [
        'Execution not found',
        'Only failed or timed-out executions',
        'no valid workflow snapshot',
        'not part of this run',
        'no longer exists',
        'outcome is unknown',
        'no completed upstream steps',
        'carried steps have since changed',
        'Explicit confirmation',
        'A valid step id',
      ].some((fragment) => message.includes(fragment))
      if (known) return badRequest(message)
      if (message.startsWith('Failed to resume execution: RESUME_SOURCE_NOT_FAILED')) {
        return badRequest('Only failed or timed-out executions can be replayed from a step')
      }
      if (message.startsWith('Failed to resume execution: RESUME_KEY_INVALID')
          || message.startsWith('Failed to resume execution: RESUME_NODE_LIST_INVALID')) {
        return badRequest('The replay request was rejected by the replay guard')
      }
      if (message === 'Workflow validation failed' || message.includes('not valid') || message.startsWith('Invalid')) {
        return badRequest('Workflow validation failed')
      }
      return serverError('Failed to replay the execution from the chosen step')
    }
  },
})

export const { POST } = handlers
