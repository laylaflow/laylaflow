import { createHandlers, ok, rateLimited, requireOrgRole, serviceUnavailable } from '@/lib/api-handler'
import logger from '@/lib/logger'
import { buildAttentionBrief } from '@/services/laypilot-brief'
import { checkRateLimit } from '@/services/rate-limiter'

/**
 * What needs attention in the signed-in organization, for LayPilot's opening screen.
 * Counts only, over the last 24 hours. No model is called, so it spends no AI budget.
 */
export const { GET } = createHandlers({
  async GET(_req, ctx) {
    const denied = requireOrgRole(ctx, ['owner', 'admin', 'member'])
    if (denied) return denied
    try {
      const limit = await checkRateLimit(`jarvis-brief:${ctx.userId}`, 30, 60_000)
      if (!limit.allowed) return rateLimited(Math.max(1, Math.ceil((limit.resetAt - Date.now()) / 1000)))
    } catch {
      return serviceUnavailable('LayPilot is temporarily unavailable')
    }
    try {
      return ok(await buildAttentionBrief(ctx.orgId))
    } catch (error) {
      logger.error({ orgId: ctx.orgId, userId: ctx.userId, error }, 'LayPilot brief failed')
      return serviceUnavailable('Could not load what needs attention')
    }
  },
})
