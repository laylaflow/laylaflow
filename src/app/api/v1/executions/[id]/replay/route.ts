import { createHandlers, ok, notFound, badRequest, verifyOrgAccess, requireOrgRole } from '@/lib/api-handler'
import { replayExecution } from '@/services/execution-engine'
import { TABLES } from '@/lib/db'
import logger from '@/lib/logger'

const handlers = createHandlers({
  async POST(req, ctx, params) {
    const denial = requireOrgRole(ctx, ['owner', 'admin', 'member'])
    if (denial) return denial
    const id = params.id
    const execution = await verifyOrgAccess(TABLES.executions, id, ctx.orgId)
    if (!execution) return notFound('Execution not found')

    let body: unknown
    try { body = await req.json() } catch { return badRequest('Replay confirmation is required') }
    if (!body || typeof body !== 'object' || (body as Record<string, unknown>).confirmSideEffects !== true) {
      return badRequest('Explicit confirmation is required because replay starts a new run and may repeat external side effects')
    }

    const suppliedKey = req.headers.get('idempotency-key')?.trim()
    if (suppliedKey && (suppliedKey.length > 200 || /[\\r\\n]/.test(suppliedKey))) {
      return badRequest('Idempotency-Key must be at most 200 characters and contain no line breaks')
    }

    try {
      const newId = await replayExecution(id, ctx.userId, {
        confirmSideEffects: true,
        retryRequestKey: suppliedKey || `replay:${id}`,
      })
      return ok({ executionId: newId })
    } catch (error) {
      logger.error({ err: error, executionId: id, orgId: ctx.orgId }, 'Execution replay request failed')
      return badRequest(error instanceof Error && error.message.includes('Explicit confirmation')
        ? error.message
        : 'Failed to replay this execution')
    }
  },
})

export const { POST } = handlers
