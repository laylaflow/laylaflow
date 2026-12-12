import { createHandlers, ok, badRequest, notFound, serverError, requireOrgRole } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { reviewSdkNodePackage } from '@/services/sdk-node-packages'
import { readBoundedRequestJson } from '@/services/http-utils'
import { requestLogger } from '@/lib/logger'
import { isPlatformOperator } from '@/lib/operator'

/**
 * POST /api/v1/sdk-node-packages/{id}/review
 *
 * Admin reviews a submitted SDK node package. Approves (status →
 * published) or rejects (status → rejected).
 *
 * Platform operators only (PLATFORM_OPERATOR_EMAILS), and they must also be
 * an owner/admin of their own org. Publishing makes a package visible to every
 * organization, so it cannot be a per-organization permission: otherwise any
 * customer admin could approve their own submission. Everyone else gets the
 * same 404 as a route that does not exist.
 *
 * Body:
 *   { approved: boolean }
 */
const handlers = createHandlers({
  async POST(req, ctx, params) {
    if (!isPlatformOperator(ctx.email)) return notFound()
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
