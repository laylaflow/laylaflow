import { badRequest, createHandlers, notFound, ok, serverError } from '@/lib/api-handler'
import { AgentOutcomeError, loadScorecard } from '@/services/virtual-office/agent-outcomes'

// GET /api/v1/virtual-office/agents/[agentId]/outcomes?days=30 — how the agent's work was received: finished or failed,
// approved, edited or rejected by reviewers, thumbs, a weekly trend, and a warning when the numbers are poor.
export const { GET } = createHandlers({
  async GET(req, ctx, params) {
    const agentId = String(params.agentId || '')
    if (!agentId) return badRequest('agentId is required')
    const days = Number(new URL(req.url).searchParams.get('days') ?? 30)
    try {
      return ok(await loadScorecard(ctx.orgId, agentId, ctx.userId, Number.isFinite(days) ? days : 30))
    } catch (error) {
      if (error instanceof AgentOutcomeError) return notFound(error.message)
      return serverError('Failed to load the agent scorecard')
    }
  },
})
