import { createHandlers, ok, serverError, badRequest, notFound } from '@/lib/api-handler'
import logger from '@/lib/logger'
import { AgentOrchestrationError, getAgentOrchestrationResult, requestAgentOrchestrationCancellation } from '@/services/agent-orchestration-store'

const handlers = createHandlers({
  async GET(_req, ctx, params) {
    const runId = params.runId
    if (!runId || runId.length > 200) return badRequest('Invalid orchestration run id')
    try {
      const result = await getAgentOrchestrationResult({
        runId, orgId: ctx.orgId, userId: ctx.userId,
        isAdmin: ctx.role === 'owner' || ctx.role === 'admin',
      })
      if (!result) return notFound('Orchestration run not found')
      return ok(result)
    } catch (error) {
      if (error instanceof AgentOrchestrationError && error.code === 'INVALID_INPUT') return badRequest('Invalid orchestration run id')
      logger.error({ error, runId, orgId: ctx.orgId, userId: ctx.userId }, 'Could not load durable agent orchestration result')
      return serverError('Could not load orchestration result')
    }
  },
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

export const { GET, DELETE } = handlers
