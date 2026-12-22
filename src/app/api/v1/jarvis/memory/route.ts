import { createHandlers, ok, rateLimited, requireOrgRole, serverError, serviceUnavailable } from '@/lib/api-handler'
import logger from '@/lib/logger'
import { listMyNotes, realLayPilotMemoryDeps } from '@/services/laypilot-memory'
import { checkRateLimit } from '@/services/rate-limiter'

/**
 * The notes LayPilot keeps for the signed-in person in this organization. Private: only their own are ever listed.
 * Notes are saved by confirming a card in LayPilot, never through this route.
 */
export const { GET } = createHandlers({
  async GET(_req, ctx) {
    const denied = requireOrgRole(ctx, ['owner', 'admin', 'member'])
    if (denied) return denied
    try {
      const limit = await checkRateLimit(`jarvis-memory:${ctx.userId}`, 60, 60_000)
      if (!limit.allowed) return rateLimited(Math.max(1, Math.ceil((limit.resetAt - Date.now()) / 1000)))
    } catch {
      return serviceUnavailable('LayPilot is temporarily unavailable')
    }
    try {
      return ok({ notes: await listMyNotes(realLayPilotMemoryDeps(), ctx.orgId, ctx.userId) })
    } catch (error) {
      logger.error({ orgId: ctx.orgId, userId: ctx.userId, error }, 'LayPilot notes load failed')
      return serverError('Could not load what LayPilot remembers')
    }
  },
})
