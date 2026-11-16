import { createHandlers, badRequest, ok, requireOrgRole } from '@/lib/api-handler'
import { installConnector } from '@/services/marketplace-service'

/**
 * POST /api/v1/marketplace/install
 *
 * Install a marketplace listing into the caller's org. Creates a copy
 * of the connector definition in the org's custom_connectors table.
 *
 * Body:
 *   { listingId }
 */

const handlers = createHandlers({
  async POST(req, ctx) {
    // Installing a connector writes into the org's custom_connectors table;
    // only owners and admins may do that (same gate as custom-connectors POST).
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied

    let body: Record<string, unknown>
    try { body = await req.json() } catch { return badRequest('Invalid JSON body') }

    const listingId = typeof body.listingId === 'string' ? body.listingId : ''
    if (!listingId) return badRequest('listingId is required')

    const result = await installConnector({
      listingId,
      orgId: ctx.orgId,
      userId: ctx.userId,
    })

    if (!result.success) {
      return badRequest(result.error ?? 'Install failed')
    }

    return ok({ message: 'Connector installed', connectorId: result.connectorId })
  },
})

export const { POST } = handlers
