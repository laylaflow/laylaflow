import { createHandlers, ok, notFound, AuthContext } from '@/lib/api-handler'
import { loadIntegrationManifest } from '@/services/connector-sdk'

const handlers = createHandlers({
  async GET(_req, _ctx, params) {
    const manifest = loadIntegrationManifest(params.key)
    if (!manifest) return notFound('Integration not found')

    const op = manifest.operations.find(o => o.key === params.opId)
    if (!op) return notFound('Operation not found')

    return ok({
      key: op.key,
      name: op.name,
      description: op.description,
      inputs: op.inputs,
      outputs: op.outputs,
    })
  },
})

export const { GET } = handlers
