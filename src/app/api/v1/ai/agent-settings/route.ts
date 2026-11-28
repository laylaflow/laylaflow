import { createHandlers, ok, badRequest, serverError, serviceUnavailable, requireOrgRole } from '@/lib/api-handler'
import { readBoundedRequestJson } from '@/services/http-utils'
import { validateInput } from '@/lib/validations'
import { AgentSettingsInputSchema, AgentSettingsUnavailableError, loadAgentSettings, saveAgentSettings } from '@/services/agent-settings'

// Organization switches for agent memory and delegation (both default OFF).
// Any member can read them; only owners and admins can change them.
// Session-only: not mapped to any API token scope.
export const { GET, PUT } = createHandlers({
  async GET(_req, ctx) {
    try {
      return ok({ settings: await loadAgentSettings(ctx.orgId) })
    } catch (error) {
      if (error instanceof AgentSettingsUnavailableError) return serviceUnavailable('Agent settings are temporarily unavailable')
      return serverError('Failed to load agent settings')
    }
  },

  async PUT(req, ctx) {
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied
        let body: unknown
    try { body = await readBoundedRequestJson(req, 4 * 1024) }
    catch { return badRequest('Invalid or oversized JSON body') }
    const parsed = validateInput(AgentSettingsInputSchema, body)
    if ('error' in parsed) return badRequest(parsed.error)
    try { await saveAgentSettings(ctx.orgId, ctx.userId, parsed.data) }
    catch { return serverError('Failed to save agent settings') }
    return ok({ settings: parsed.data })
  },
})
