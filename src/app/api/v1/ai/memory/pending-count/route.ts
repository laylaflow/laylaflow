import { createHandlers, ok, serverError } from '@/lib/api-handler'
import logger from '@/lib/logger'
import { countPendingSuggestions } from '@/services/agent-memory'
import { SupabaseMemoryStore } from '@/services/agent-memory-supabase-store'
import { actorFromContext } from '@/services/agent-memory-api'

// How many agent/import suggestions are waiting for THIS person to approve (a count only: no text).
// Session-only: not mapped to any API token scope.
const deps = { store: new SupabaseMemoryStore() }

export const { GET } = createHandlers({
  async GET(_req, ctx) {
    try {
      return ok({ count: await countPendingSuggestions(deps, await actorFromContext(ctx)) })
    } catch (error) {
      logger.error({ orgId: ctx.orgId, error }, 'Pending memory count failed')
      return serverError('Failed to count pending memory suggestions')
    }
  },
})
