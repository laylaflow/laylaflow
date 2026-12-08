import { createHandlers, ok, badRequest, forbidden, notFound, serverError } from '@/lib/api-handler'
import { readBoundedRequestJson } from '@/services/http-utils'
import { validateInput } from '@/lib/validations'
import logger from '@/lib/logger'
import { writeAuditLog } from '@/services/audit-log'
import { approveMemory, deleteMemory, supersedeMemory, type MemoryResult } from '@/services/agent-memory'
import { SupabaseMemoryStore } from '@/services/agent-memory-supabase-store'
import { UpdateMemoryBodySchema, actorFromContext } from '@/services/agent-memory-api'

// Approve a pending memory, correct a memory (the old text is kept as history), or delete it.
const deps = { store: new SupabaseMemoryStore() }
const idOk = (id: unknown): id is string => typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/.test(id)

function refusal(result: Extract<MemoryResult<unknown>, { ok: false }>) {
  if (result.code === 'MEMORY_NOT_FOUND') return notFound('Memory not found')
  if (result.code === 'MEMORY_FORBIDDEN') return forbidden(result.message)
  return badRequest(result.message)
}

const audit = (ctx: { orgId: string; userId: string }, action: string, id: string, metadata: Record<string, unknown> = {}) =>
  writeAuditLog({ orgId: ctx.orgId, userId: ctx.userId, action, resourceType: 'agent_memory', resourceId: id, metadata })
    .catch(error => logger.error({ orgId: ctx.orgId, error }, 'Memory audit log failed'))

export const { PATCH, DELETE } = createHandlers({
  async PATCH(req, ctx, params) {
    if (!idOk(params.id)) return notFound('Memory not found')
    let body: unknown
    try { body = await readBoundedRequestJson(req, 16 * 1024) }
    catch { return badRequest('Invalid or oversized JSON body') }
    const parsed = validateInput(UpdateMemoryBodySchema, body)
    if ('error' in parsed) return badRequest(parsed.error)
    try {
      const actor = await actorFromContext(ctx)
      if (parsed.data.action === 'approve') {
        const result = await approveMemory(deps, actor, params.id)
        if (!result.ok) return refusal(result)
        await audit(ctx, 'memory.approved', params.id)
        return ok({ memory: result.record })
      }
      const result = await supersedeMemory(deps, actor, params.id, { content: parsed.data.content, retentionDays: parsed.data.retentionDays })
      if (!result.ok) return refusal(result)
      await audit(ctx, 'memory.corrected', result.record.id, { replaced: params.id })
      return ok({ memory: result.record })
    } catch (error) {
      logger.error({ orgId: ctx.orgId, error }, 'Memory update failed')
      return serverError('Failed to update memory')
    }
  },

  async DELETE(_req, ctx, params) {
    if (!idOk(params.id)) return notFound('Memory not found')
    try {
      const actor = await actorFromContext(ctx)
      const result = await deleteMemory(deps, actor, params.id)
      if (!result.ok) return refusal(result)
      await audit(ctx, 'memory.deleted', params.id, { erased: result.erased })
      return ok({ deleted: true, erased: result.erased })
    } catch (error) {
      logger.error({ orgId: ctx.orgId, error }, 'Memory delete failed')
      return serverError('Failed to delete memory')
    }
  },
})
