import { createHandlers, ok, notFound, serverError, verifyOrgAccess, requireOrgRole } from '@/lib/api-handler'
import logger from '@/lib/logger'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { testCredential } from '@/services/integration-manager'

/**
 * POST /api/v1/credentials/[id]/test
 * 
 * Tests a credential by making a real API call to verify it works.
 * Works for ALL auth types (not just OAuth2).
 */
const handlers = createHandlers({
  async POST(_req, ctx, params) {
    const id = params.id
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied
    const credential = await verifyOrgAccess(TABLES.credentials, id, ctx.orgId)
    if (!credential) return notFound('Credential not found')

    try {
      const result = await testCredential(id)
      if (result.success) {
        return ok({ valid: true })
      }
      return ok({ valid: false, error: 'Credential test failed' })
    } catch (err) {
      logger.error({ err, credentialId: id }, 'Credential test failed unexpectedly')
      return serverError('Credential test failed')
    }
  },
})

export const { POST } = handlers
