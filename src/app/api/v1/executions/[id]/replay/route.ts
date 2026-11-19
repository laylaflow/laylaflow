import { NextResponse } from 'next/server'
import { createHandlers, ok, notFound, badRequest, serverError, verifyOrgAccess, requireOrgRole } from '@/lib/api-handler'
import { replayExecution } from '@/services/execution-engine'
import { TABLES } from '@/lib/db'
import logger from '@/lib/logger'
import { readBoundedRequestJson } from '@/services/http-utils'

const handlers = createHandlers({
  async POST(req, ctx, params) {
    const denial = requireOrgRole(ctx, ['owner', 'admin', 'member'])
    if (denial) return denial
    const id = params.id
    const execution = await verifyOrgAccess(TABLES.executions, id, ctx.orgId)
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
      const message = error instanceof Error ? error.message : ''
      if (message === 'Only terminal executions can be replayed') {
        return NextResponse.json({ success: false, error: message, code: 'REPLAY_SOURCE_NOT_TERMINAL' }, { status: 409 })
      }
      if (message.includes('no valid workflow snapshot') || message.includes('no valid workflow version snapshot')) {
        return NextResponse.json({ success: false, error: 'The original execution snapshot is incomplete and cannot be replayed safely.', code: 'REPLAY_SNAPSHOT_INVALID' }, { status: 409 })
      }
      if (message.includes('unknown provider outcome')) {
        return NextResponse.json({ success: false, error: message, code: 'REPLAY_OUTCOME_UNKNOWN' }, { status: 409 })
      }
      logger.error({ err: error, executionId: id, orgId: ctx.orgId }, 'Execution replay request failed')
      return serverError('Failed to replay this execution')
    }
  },
})

export const { POST } = handlers
