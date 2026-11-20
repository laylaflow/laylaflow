import { createHandlers, ok, serverError } from '@/lib/api-handler'
import logger from '@/lib/logger'
import { AgentOrchestrationError, listAgentOrchestrationNodes } from '@/services/agent-orchestration-store'

const handlers = createHandlers({
  async GET(_req, ctx) {
    try {
      const runs = await listAgentOrchestrationNodes({
        orgId: ctx.orgId,
        userId: ctx.userId,
        isAdmin: ctx.role === 'owner' || ctx.role === 'admin',
        limit: 75,
      })
      return ok(runs)
    } catch (error) {
      if (error instanceof AgentOrchestrationError && error.code === 'INVALID_INPUT') {
        return serverError('Could not load orchestration state')
      }
      logger.error({ error, orgId: ctx.orgId, userId: ctx.userId }, 'Could not load durable agent orchestration state')
      return serverError('Could not load orchestration state')
    }
  },
})

export const { GET } = handlers
