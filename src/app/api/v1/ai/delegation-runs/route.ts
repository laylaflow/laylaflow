import { createHandlers, ok, serverError } from '@/lib/api-handler'
import logger from '@/lib/logger'
import { loadDelegationHistory } from '@/services/agent-delegation-history'

// Read-only history of delegated child agent runs (metadata only). Owners and
// admins see the whole organization; everyone else sees only delegations under
// runs they started. Session-only: not mapped to any API token scope.
export const { GET } = createHandlers({
  async GET(_req, ctx) {
    try {
      return ok({ delegations: await loadDelegationHistory(ctx) })
    } catch (error) {
      logger.error({ orgId: ctx.orgId, error }, 'Delegation history failed')
      return serverError('Failed to load delegation history')
    }
  },
})
