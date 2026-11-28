import { createHandlers, ok, badRequest, notFound, serverError, requireOrgRole, verifyOrgAccess } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { getSdkNodePackage } from '@/services/sdk-node-packages'
import { requestLogger } from '@/lib/logger'

/**
 * GET /api/v1/sdk-node-packages/{id} — get a single SDK node package.
 *
 * Returns the package metadata. The tarball is NOT returned here —
 * the engine fetches it from Supabase Storage at workflow execution
 * time. A separate download route (authenticated, org-scoped) will
 * be added when the runtime is wired.
 *
 * Published packages are visible to everyone; non-published packages
 * are only visible to the publisher org.
 */
const handlers = createHandlers({
  async GET(_req, ctx, params) {
    const id = params.id
    if (!id || id.length > 100) return badRequest('id is required and must be at most 100 characters')

    const pkg = await getSdkNodePackage({ id, orgId: ctx.orgId })
    if (!pkg) return notFound('SDK node package not found')
    return ok(pkg)
  },
})

export const { GET } = handlers
