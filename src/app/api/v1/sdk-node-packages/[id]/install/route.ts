import { createHandlers, ok, badRequest, notFound, serverError, requireOrgRole } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { installSdkNodePackage } from '@/services/sdk-node-packages'
import { requestLogger } from '@/lib/logger'

/**
 * POST /api/v1/sdk-node-packages/{id}/install
 *
 * Install a published SDK node package into the caller's org. The
 * install is a metadata copy — the tarball stays in the shared Storage
 * bucket; the engine loads it at workflow execution time keyed by the
 * package id + version.
 *
 * Member-and-above. The install increments the package's install_count.
 */
const handlers = createHandlers({
  async POST(req, ctx, params) {
    const denial = requireOrgRole(ctx, ['owner', 'admin', 'member']); if (denial) return denial
    const log = requestLogger(req, ctx)
    const id = params.id
    if (!id || id.length > 100) return badRequest('id is required and must be at most 100 characters')

    const result = await installSdkNodePackage({ packageId: id, orgId: ctx.orgId })
    if (!result.ok) {
      if (result.error?.includes('not found')) return notFound(result.error)
      return serverError(result.error || 'Failed to install SDK node package')
    }
    log.info({ packageId: id, orgId: ctx.orgId }, 'SDK node package installed')
    return ok({ installed: true })
  },
})

export const { POST } = handlers
