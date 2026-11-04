import { createHandlers, ok, notFound, verifyOrgAccess, AuthContext } from '@/lib/api-handler'
import { replayExecution } from '@/services/execution-engine'
import { supabaseAdmin, TABLES } from '@/lib/db'

const handlers = createHandlers({
  async POST(_req, ctx, params) {
    const id = params.id
    const execution = await verifyOrgAccess(TABLES.executions, id, ctx.orgId)
    if (!execution) return notFound('Execution not found')

    const newId = await replayExecution(id, ctx.userId)
    return ok({ executionId: newId })
  },
})

export const { POST } = handlers
