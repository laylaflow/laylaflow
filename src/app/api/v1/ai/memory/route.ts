import { createHandlers, ok, badRequest, forbidden, serverError } from '@/lib/api-handler'
import { readBoundedRequestJson } from '@/services/http-utils'
import { validateInput } from '@/lib/validations'
import logger from '@/lib/logger'
import { writeAuditLog } from '@/services/audit-log'
import { createMemory, exportMemories, type MemoryScope } from '@/services/agent-memory'
import { SupabaseMemoryStore } from '@/services/agent-memory-supabase-store'
import { CreateMemoryBodySchema, actorFromContext, loadSuggestionOrigins } from '@/services/agent-memory-api'

// Agent memory (Phase 3.4). Session-only: not mapped to any API token scope.
// GET lists what the caller may read (including pending items awaiting approval).
// POST saves a note as a person; agent-written memory is never created here.
const deps = { store: new SupabaseMemoryStore() }

export const { GET, POST } = createHandlers({
  async GET(_req, ctx) {
    try {
      const actor = await actorFromContext(ctx)
      const records = await exportMemories(deps, actor)
      const origins = await loadSuggestionOrigins(ctx.orgId, ctx.userId, records.flatMap(record => (record.source === 'agent' && record.sourceRunId ? [record.sourceRunId] : [])))
      return ok({ memories: records.map(record => ({ ...record, origin: record.sourceRunId ? origins.get(record.sourceRunId) ?? null : null })) })
    } catch (error) {
      logger.error({ orgId: ctx.orgId, error }, 'Memory list failed')
      return serverError('Failed to load memory')
    }
  },

  async POST(req, ctx) {
    let body: unknown
    try { body = await readBoundedRequestJson(req, 16 * 1024) }
    catch { return badRequest('Invalid or oversized JSON body') }
    const parsed = validateInput(CreateMemoryBodySchema, body)
    if ('error' in parsed) return badRequest(parsed.error)
    try {
      const actor = await actorFromContext(ctx)
      const scope: MemoryScope = parsed.data.scope.kind === 'user' ? { kind: 'user', userId: ctx.userId } : parsed.data.scope
      const result = await createMemory({ store: deps.store }, actor, { scope, content: parsed.data.content, kind: parsed.data.kind, source: 'user', retentionDays: parsed.data.retentionDays })
      if (!result.ok) return result.code === 'MEMORY_FORBIDDEN' ? forbidden(result.message) : badRequest(result.message)
      await writeAuditLog({ orgId: ctx.orgId, userId: ctx.userId, action: 'memory.created', resourceType: 'agent_memory', resourceId: result.record.id, metadata: { scope: result.record.scope.kind, kind: result.record.kind } })
        .catch(error => logger.error({ orgId: ctx.orgId, error }, 'Memory audit log failed'))
      return ok({ memory: result.record })
    } catch (error) {
      logger.error({ orgId: ctx.orgId, error }, 'Memory create failed')
      return serverError('Failed to save memory')
    }
  },
})
