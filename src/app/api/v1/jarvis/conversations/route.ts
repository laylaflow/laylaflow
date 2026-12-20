import { createHandlers, ok, rateLimited, requireOrgRole, serverError, serviceUnavailable } from '@/lib/api-handler'
import logger from '@/lib/logger'
import { checkRateLimit } from '@/services/rate-limiter'
import { deleteAllConversations, listConversations, supabaseConversationStore } from '@/services/laypilot-conversations'

/**
 * A person's saved LayPilot (internal name: jarvis) conversations in the signed-in organization.
 * Always scoped to ctx.orgId and ctx.userId from the session: nothing in the request chooses whose they are.
 */
const handlers = createHandlers({
  async GET(_req, ctx) {
    const denied = requireOrgRole(ctx, ['owner', 'admin', 'member'])
    if (denied) return denied
    try {
      const limit = await checkRateLimit(`jarvis-conversations:${ctx.userId}`, 60, 60_000)
      if (!limit.allowed) return rateLimited(Math.max(1, Math.ceil((limit.resetAt - Date.now()) / 1000)))
    } catch {
      return serviceUnavailable('LayPilot is temporarily unavailable')
    }
    try {
      return ok({ conversations: await listConversations(supabaseConversationStore, ctx.orgId, ctx.userId) })
    } catch (error) {
      logger.error({ orgId: ctx.orgId, userId: ctx.userId, error }, 'LayPilot conversation list failed')
      return serverError('Could not load your LayPilot conversations')
    }
  },

  /** Clears every saved conversation of the signed-in person in this organization. */
  async DELETE(_req, ctx) {
    const denied = requireOrgRole(ctx, ['owner', 'admin', 'member'])
    if (denied) return denied
    try {
      const limit = await checkRateLimit(`jarvis-conversations-delete:${ctx.userId}`, 10, 60_000)
      if (!limit.allowed) return rateLimited(Math.max(1, Math.ceil((limit.resetAt - Date.now()) / 1000)))
    } catch {
      return serviceUnavailable('LayPilot is temporarily unavailable')
    }
    try {
      return ok({ deleted: await deleteAllConversations(supabaseConversationStore, ctx.orgId, ctx.userId) })
    } catch (error) {
      logger.error({ orgId: ctx.orgId, userId: ctx.userId, error }, 'LayPilot conversation clear failed')
      return serverError('Could not delete your LayPilot conversations')
    }
  },
})

export const { GET, DELETE } = handlers
