import { tokenMayUseWorkflow } from '@/services/token-workflow-allowlist'
import { NextResponse } from 'next/server'
import { createHandlers, ok, notFound, badRequest, serverError, verifyOrgAccess, requireOrgRole, forbidden } from '@/lib/api-handler'
import { replayExecution, ExecutionReplayError, IdempotencyConflictError } from '@/services/execution-engine'
import { TABLES } from '@/lib/db'
import logger from '@/lib/logger'
import { readBoundedRequestJson } from '@/services/http-utils'

const handlers = createHandlers({
  async POST(req, ctx, params) {
    const denial = requireOrgRole(ctx, ['owner', 'admin', 'member'])
    if (denial) return denial
    const id = params.id
    const execution = await verifyOrgAccess(TABLES.executions, id, ctx.orgId)
    if (!(await tokenMayUseWorkflow(ctx, String(execution?.workflow_id ?? '')))) return forbidden('This API token is not allowed to use this workflow')
    if (!execution) return notFound('Execution not found')

    let body: Record<string, unknown>
    try { body = await readBoundedRequestJson(req, 1024) }
    catch { return badRequest('Replay confirmation must be a valid JSON object no larger than 1 KB') }
    if (body.confirmSideEffects !== true) {
      return badRequest('Explicit confirmation is required because replay starts a new run and may repeat external side effects')
    }

    const suppliedKey = req.headers.get('idempotency-key')?.trim()
    if (suppliedKey && (suppliedKey.length > 200 || /[\r\n]/.test(suppliedKey))) {
      return badRequest('Idempotency-Key must be at most 200 characters and contain no line breaks')
    }

    try {
      const newId = await replayExecution(id, ctx.userId, {
        confirmSideEffects: true,
        retryRequestKey: suppliedKey || `replay:${id}`,
      })
      return ok({ executionId: newId })
    } catch (error) {
      if (error instanceof ExecutionReplayError) {
        if (error.code === 'source_not_found') return notFound('Execution not found')
        if (error.code === 'confirmation_required' || error.code === 'idempotency_key_invalid') return badRequest(error.message)
        if (error.code === 'source_not_terminal') {
          return NextResponse.json({ success: false, error: error.message, code: 'REPLAY_SOURCE_NOT_TERMINAL' }, { status: 409 })
        }
        if (error.code === 'reconciled_side_effect') {
          return NextResponse.json({ success: false, error: error.message, code: 'REPLAY_RECONCILED_SIDE_EFFECT' }, { status: 409 })
        }
        if (error.code === 'outcome_unknown') {
          return NextResponse.json({ success: false, error: error.message, code: 'REPLAY_OUTCOME_UNKNOWN' }, { status: 409 })
        }
        if (error.code === 'snapshot_invalid') {
          return NextResponse.json({ success: false, error: 'The original execution snapshot is incomplete and cannot be replayed safely.', code: 'REPLAY_SNAPSHOT_INVALID' }, { status: 409 })
        }
      }
      if (error instanceof IdempotencyConflictError) {
        return NextResponse.json({ success: false, error: error.message, code: 'IDEMPOTENCY_KEY_CONFLICT' }, { status: 409 })
      }
      logger.error({ err: error, executionId: id, orgId: ctx.orgId }, 'Execution replay request failed')
      return serverError('Failed to replay this execution')
    }
  },
})

export const { POST } = handlers
