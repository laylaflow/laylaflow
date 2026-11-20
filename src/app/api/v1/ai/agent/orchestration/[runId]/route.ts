import { createHandlers, ok, serverError, badRequest, notFound } from '@/lib/api-handler'
import logger from '@/lib/logger'
import { AgentOrchestrationError, requestAgentOrchestrationCancellation } from '@/services/agent-orchestration-store'

const handlers = createHandlers({
  async DELETE(_req, ctx, params) {
    const runId = params.runId
    if (!runId || runId.length > 200) return badRequest('Invalid orchestration run id')
    try {
      const cancelled = await requestAgentOrchestrationCancellation({
        runId,
        orgId: ctx.orgId,
        userId: ctx.userId,
      })
      if (!cancelled) return notFound('Orchestration run not found or is already terminal')
      return ok({ runId, cancellationRequested: true })
    } catch (error) {
      if (error instanceof AgentOrchestrationError && error.code === 'INVALID_INPUT') return badRequest('Invalid orchestration run id')
      logger.error({ error, runId, orgId: ctx.orgId, userId: ctx.userId }, 'Could not cancel durable agent orchestration')
      return serverError('Could not cancel orchestration run')
    }
  },
})

export const { DELETE } = handlers
