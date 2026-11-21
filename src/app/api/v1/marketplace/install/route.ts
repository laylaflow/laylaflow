import { createHandlers, badRequest, forbidden, ok, rateLimited, requireOrgRole } from '@/lib/api-handler'
import { installConnector } from '@/services/marketplace-service'
import { checkRateLimit } from '@/services/rate-limiter'
import { writeAuditLog } from '@/services/audit-log'
import { readBoundedRequestJson } from '@/services/http-utils'

/**
 * POST /api/v1/marketplace/install — install a marketplace listing into
 * the caller's org.
 *
 * Creates a copy of the connector definition in the org's
 * custom_connectors table WITH PROVENANCE (source listing, immutable
 * semver, trust tier) and returns the frozen side-effect summary so the
 * installing admin sees exactly what the connector does before the
 * first node runs. Installing a connector writes into the org, so only
 * owners and admins may do it (same gate as custom-connectors POST).
 * Mutations are person actions: API service tokens are denied.
 *
 * Body:
 *   { listingId }
 */

const handlers = createHandlers({
  async POST(req, ctx) {
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied
    if (ctx.apiTokenId) {
      return forbidden('Marketplace installs must be made by a signed-in person')
    }

    let body: Record<string, unknown>
    try { body = await readBoundedRequestJson(req, 16 * 1024) }
    catch { return badRequest('Invalid or oversized JSON body') }

    try {
      const limit = await checkRateLimit(`marketplace-install:${ctx.orgId}`, 10, 60_000)
      if (!limit.allowed) return rateLimited(Math.max(1, Math.ceil((limit.resetAt - Date.now()) / 1000)))
    } catch {
      return forbidden('Install is temporarily unavailable')
    }

    const listingId = typeof body.listingId === 'string' ? body.listingId : ''
    if (!listingId) return badRequest('listingId is required')

    const result = await installConnector({
      listingId,
      orgId: ctx.orgId,
      userId: ctx.userId,
    })

    try {
      await writeAuditLog({
        orgId: ctx.orgId,
        userId: ctx.userId,
        action: 'marketplace.installed',
        resourceType: 'marketplace_listing',
        resourceId: listingId,
        metadata: {
          installedConnectorId: result.connectorId ?? null,
          semver: result.provenance?.semver ?? null,
          trustTier: result.provenance?.trustTier ?? null,
          installAccepted: result.success,
          serviceError: result.success ? null : result.error ?? null,
        },
      })
    } catch {
      // Audit write failures never fail the request.
    }

    if (!result.success) {
      return badRequest(result.error ?? 'Install failed')
    }

    return ok({
      message: 'Connector installed',
      connectorId: result.connectorId,
      provenance: result.provenance,
      sideEffects: result.sideEffects,
    })
  },
})

export const { POST } = handlers
