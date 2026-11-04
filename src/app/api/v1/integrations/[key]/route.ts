import { createHandlers, ok, notFound, AuthContext } from '@/lib/api-handler'
import { loadIntegrationManifest } from '@/services/connector-sdk'

const handlers = createHandlers({
  async GET(_req, _ctx, params) {
    const manifest = loadIntegrationManifest(params.key)
    if (!manifest) return notFound('Integration not found')
    return ok(manifest)
  },
})

export const { GET } = handlers
