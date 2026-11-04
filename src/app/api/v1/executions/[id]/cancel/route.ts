import { createHandlers, ok, notFound, badRequest, verifyOrgAccess, AuthContext } from '@/lib/api-handler'
import { cancelExecution } from '@/services/execution-engine'
import { supabaseAdmin, TABLES } from '@/lib/db'

const handlers = createHandlers({
  async POST(_req, ctx, params) {
    const id = params.id
    const resource = await verifyOrgAccess(TABLES.executions, id, ctx.orgId)
    if (!resource) return notFound('Execution not found')

    if (!['pending', 'running', 'interrupted', 'waiting'].includes(String(resource.status))) {
      return badRequest('Only pending, running, interrupted, or waiting executions can be cancelled')
    }

    await cancelExecution(id)
    return ok({ cancelled: true })
  },
})

export const { POST } = handlers
