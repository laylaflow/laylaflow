import { createHandlers, ok, badRequest, serverError, requireOrgRole } from '@/lib/api-handler'
import { installOfficePack } from '@/services/office-packs'
import { requestLogger } from '@/lib/logger'

/**
 * POST /api/v1/virtual-office/packs/{packKey}/install
 *
 * Install a starter office pack — creates all the agent roles for
 * the pack in the caller's org. Idempotent: roles with the same name
 * are skipped. Owner/admin only.
 */
const handlers = createHandlers({
  async POST(req, ctx, params) {
    const denial = requireOrgRole(ctx, ['owner', 'admin']); if (denial) return denial
    const log = requestLogger(req, ctx)
    const packKey = params.packKey
    if (!packKey || packKey.length > 60) return badRequest('Invalid pack key')

    const result = await installOfficePack({ orgId: ctx.orgId, userId: ctx.userId, packKey })
    if (result.error) return result.error.startsWith('Unknown pack') ? badRequest(result.error) : serverError(result.error)
    if (result.failed.length > 0) {
      log.error({ packKey, installed: result.installed, failed: result.failed }, 'Office pack install partially failed')
      return serverError(`Could not install: ${result.failed.join(', ')}. Installed ${result.installed.length}; run the install again to retry.`)
    }
    log.info({ packKey, installed: result.installed.length, skipped: result.skipped.length }, 'Office pack installed')
    return ok(result)
  },
})

export const { POST } = handlers
