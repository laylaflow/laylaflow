import { createHandlers, ok, AuthContext } from '@/lib/api-handler'
import { list as listIntegrations } from '@/services/connector-sdk'

const handlers = createHandlers({
  async GET(_req, _ctx, _params) {
    const integrations = listIntegrations()
    return ok(integrations)
  },
})

export const { GET } = handlers
