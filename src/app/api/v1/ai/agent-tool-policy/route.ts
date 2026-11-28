import { createHandlers, ok, badRequest, serverError, serviceUnavailable, requireOrgRole } from '@/lib/api-handler'
import { readBoundedRequestJson } from '@/services/http-utils'
import { validateInput } from '@/lib/validations'
import { AgentToolPolicyInputSchema, AgentToolPolicyUnavailableError, loadAgentToolPolicy, saveAgentToolPolicy } from '@/services/agent-tool-policy'

// Organization policy for what agent runs may use (integrations, MCP, proposals, call and iteration caps).
// Any member can read it; only owners and admins can change it. Session-only: not mapped to any API token scope.
export const { GET, PUT } = createHandlers({
  async GET(_req, ctx) {
    try {
      return ok({ policy: await loadAgentToolPolicy(ctx.orgId) })
    } catch (error) {
      if (error instanceof AgentToolPolicyUnavailableError) return serviceUnavailable('Agent tool policy is temporarily unavailable')
      return serverError('Failed to load agent tool policy')
    }
  },

  async PUT(req, ctx) {
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied
    let body: unknown
    try { body = await readBoundedRequestJson(req, 32 * 1024) }
    catch { return badRequest('Invalid or oversized JSON body') }
    const parsed = validateInput(AgentToolPolicyInputSchema, body)
    if ('error' in parsed) return badRequest(parsed.error)
    try { await saveAgentToolPolicy(ctx.orgId, ctx.userId, parsed.data) }
    catch { return serverError('Failed to save agent tool policy') }
    return ok({ policy: parsed.data })
  },
})
