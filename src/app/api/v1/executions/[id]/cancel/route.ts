import { createHandlers, ok, notFound, badRequest, verifyOrgAccess } from '@/lib/api-handler'
import { cancelExecution } from '@/services/execution-engine'
import { TABLES } from '@/lib/db'

const handlers = createHandlers({
  async POST(_req, ctx, params) {
    const id = params.id
    const resource = await verifyOrgAccess(TABLES.executions, id, ctx.orgId)
    if (!resource) return notFound('Execution not found')

    if (!['pending', 'running', 'interrupted', 'waiting', 'cancelled', 'timeout'].includes(String(resource.status))) {
      return badRequest('Only active, cancelled, or timed-out executions can have their descendant tree reconciled')
    }

    await cancelExecution(id)
    return ok({ cancelled: true })
  },
})

export const { POST } = handlers
