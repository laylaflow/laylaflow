import { createHandlers, ok, notFound, badRequest, verifyOrgAccess } from '@/lib/api-handler'
import { replayExecution } from '@/services/execution-engine'
import { TABLES } from '@/lib/db'

const handlers = createHandlers({
  async POST(req, ctx, params) {
    const id = params.id
    const execution = await verifyOrgAccess(TABLES.executions, id, ctx.orgId)
    if (!execution) return notFound('Execution not found')

    let body: unknown
    try { body = await req.json() } catch { return badRequest('Replay confirmation is required') }
    if (!body || typeof body !== 'object' || (body as Record<string, unknown>).confirmSideEffects !== true) {
      return badRequest('Explicit confirmation is required because replay starts a new run and may repeat external side effects')
    }

    const newId = await replayExecution(id, ctx.userId, { confirmSideEffects: true })
    return ok({ executionId: newId })
  },
})

export const { POST } = handlers
