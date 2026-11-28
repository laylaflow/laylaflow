import { createHandlers, ok, badRequest, serverError, requireOrgRole } from '@/lib/api-handler'
import { listBusinessSystems, createBusinessSystem } from '@/services/business-systems'
import { readBoundedRequestJson } from '@/services/http-utils'
import { requestLogger } from '@/lib/logger'

/**
 * GET  /api/v1/business-systems — list all business systems for the org.
 * POST /api/v1/business-systems — create a new business system.
 *
 * Member-and-above for GET; owner/admin for POST.
 */
const handlers = createHandlers({
  async GET(req, ctx) {
    const url = new URL(req.url)
    const includeArchived = url.searchParams.get('archived') === 'true'
    const systems = await listBusinessSystems(ctx.orgId, includeArchived)
    return ok(systems)
  },

  async POST(req, ctx) {
    const denial = requireOrgRole(ctx, ['owner', 'admin']); if (denial) return denial
    const log = requestLogger(req, ctx)
    let body: Record<string, unknown>
    try { body = await readBoundedRequestJson(req, 8 * 1024) } catch { return badRequest('Invalid JSON body') }
    const name = typeof body.name === 'string' ? body.name.trim() : ''
    if (!name || name.length > 200) return badRequest('name is required (1-200 characters)')
    const system = await createBusinessSystem({
      orgId: ctx.orgId, userId: ctx.userId, name,
      description: typeof body.description === 'string' ? body.description : '',
      department: typeof body.department === 'string' ? body.department : 'General',
    })
    if (!system) return serverError('Failed to create business system (a system with this name may already exist)')
    log.info({ systemId: system.id, name, department: system.department }, 'Business system created')
    return ok(system)
  },
})

export const { GET, POST } = handlers
