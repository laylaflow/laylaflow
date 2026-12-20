import { createHandlers, ok, badRequest, forbidden, notFound, requireOrgRole } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { requestLogger } from '@/lib/logger'
import { validateInput, CreateMarketplaceVersionSchema } from '@/lib/validations'
import { readBoundedRequestJson } from '@/services/http-utils'
import { checkRateLimit } from '@/services/rate-limiter'
import { insertListingVersion, loadListingBySlug, loadOwnedListingSource } from '@/services/marketplace-listings'
import { sanitizeWorkflowForMarketplace } from '@/services/marketplace-publisher'

/**
 * POST /api/v1/marketplace/workflows/listings/[slug]/versions — release a new
 * immutable version of the seller's listing from the (possibly updated) source
 * workflow. Seller-only; the artifact is sanitized again and stamped with a
 * fresh checksum; the same artifact cannot be released twice.
 */
export const { POST } = createHandlers({
  async POST(req, ctx, params) {
    const log = requestLogger(req, ctx)
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied
    const limit = await checkRateLimit(`marketplace-version:${ctx.orgId}`, 12, 60_000)
    if (!limit.allowed) return badRequest('Too many release attempts; try again in a minute')

    const loaded = await loadListingBySlug(params.slug, ctx.orgId)
    if (!loaded) return notFound('Listing not found')
    const { listing, sellerView } = loaded
    if (!sellerView || listing.seller_org_id !== ctx.orgId) return forbidden('Only the seller organization can release a new version')

    let body: unknown
    try {
      body = await readBoundedRequestJson(req, 16 * 1024)
    } catch {
      return badRequest('Invalid or oversized JSON body')
    }
    const parsed = validateInput(CreateMarketplaceVersionSchema, body)
    if ('error' in parsed) return badRequest(parsed.error)

    const source = await loadOwnedListingSource(parsed.data.sourceWorkflowId, ctx.orgId)
    if (!source.ok) return forbidden(source.reason)

    const { data: listingRow } = await supabaseAdmin
      .from(TABLES.workflow_marketplace_listings)
      .select('status')
      .eq('id', listing.id)
      .maybeSingle()
    const status = (listingRow as { status?: string } | null)?.status
    if (status === 'suspended') return forbidden('This listing is suspended; contact the platform')

    const sanitized = sanitizeWorkflowForMarketplace(source.workflow.definition)
    if (!sanitized.ok) {
      log.warn({ findings: sanitized.findings }, 'Marketplace version sanitizer blocked the release')
      return badRequest(`The workflow cannot be released: ${sanitized.findings[0]}`)
    }

    const version = await insertListingVersion({
      listingId: listing.id,
      sourceWorkflowId: source.workflow.id,
      sanitized,
      changelog: parsed.data.changelog,
    })
    if (!version.ok) return badRequest(version.message)
    log.info({ listingId: listing.id, versionNumber: version.versionNumber }, 'Marketplace listing version released')
    return ok({
      versionId: version.versionId,
      versionNumber: version.versionNumber,
      requiredIntegrations: version.sanitized.required_integrations,
      requiredVariables: version.sanitized.required_variables,
      requiredDataStores: version.sanitized.required_data_stores,
      sanitizerCleared: version.sanitized.cleared,
    })
  },
})
