import { createHandlers, ok, badRequest, notFound, serverError, requireOrgRole } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { reviewSdkNodePackage } from '@/services/sdk-node-packages'
import { readBoundedRequestJson } from '@/services/http-utils'
import { requestLogger } from '@/lib/logger'

/**
 * POST /api/v1/sdk-node-packages/{id}/review
 *
 * Admin reviews a submitted SDK node package. Approves (status →
 * published) or rejects (status → rejected).
 *
 * Owner/admin only.
 *
 * Body:
 *   { approved: boolean }
 */
const handlers = createHandlers({
  async POST(req, ctx, params) {
    const denial = requireOrgRole(ctx, ['owner', 'admin']); if (denial) return denial
    const log = requestLogger(req, ctx)
    const id = params.id
    if (!id || id.length > 100) return badRequest('id is required and must be at most 100 characters')

    let body: Record<string, unknown>
    try { body = await readBoundedRequestJson(req, 4 * 1024) } catch { return badRequest('Invalid or oversized JSON body') }
    const approved = body.approved === true
    if (!approved && body.approved !== false) {
      return badRequest('approved must be a boolean (true or false)')
    }

    const result = await reviewSdkNodePackage({ packageId: id, approved, reviewerUserId: ctx.userId })
    if (!result.ok) {
      return serverError(result.error || 'Failed to review SDK node package')
    }
    log.info({ packageId: id, approved }, 'SDK node package reviewed')
    return ok({ reviewed: true, approved })
  },
})

export const { POST } = handlers
