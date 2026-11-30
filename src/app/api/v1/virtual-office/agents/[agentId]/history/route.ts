import { badRequest, createHandlers, ok, serverError } from '@/lib/api-handler'
import { loadAgentHistory } from '@/services/virtual-office/agent-history'

// GET /api/v1/virtual-office/agents/[agentId]/history — the agent's recent desk runs with tokens and cost.
export const { GET } = createHandlers({
  async GET(_req, ctx, params) {
    const agentId = String(params.agentId || '')
    if (!agentId) return badRequest('agentId is required')
    try {
      return ok(await loadAgentHistory(ctx.orgId, agentId))
    } catch {
      return serverError('Failed to load the agent history')
    }
  },
})
