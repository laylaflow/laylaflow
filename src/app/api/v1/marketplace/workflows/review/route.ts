import { createHandlers, ok, badRequest, forbidden, requireOrgRole, rateLimited } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { requestLogger } from '@/lib/logger'
import { validateInput, PublishMarketplaceVersionSchema } from '@/lib/validations'
import { readBoundedRequestJson } from '@/services/http-utils'
import { checkRateLimit } from '@/services/rate-limiter'
import { decidePublishAuthorization } from '@/services/marketplace-listings'
import { writeAuditLog } from '@/services/audit-log'

/**
 * POST /api/v1/marketplace/workflows/review — publish (approve) or reject a
 * listing version. A PAID version requires an independent platform reviewer
 * (the same allowlist as the connector marketplace — a seller can never
 * approve their own paid listing). A FREE listing is promoted by its own
 * seller owner/admin: no money moves and the sanitizer was the gate.
 */
export const { POST } = createHandlers({
  async POST(req, ctx) {
    const log = requestLogger(req, ctx)
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied
    const limit = await checkRateLimit(`marketplace-review:${ctx.userId}`, 30, 60_000)
    if (!limit.allowed) return rateLimited(60)

    let body: unknown
    try {
      body = await readBoundedRequestJson(req, 16 * 1024)
    } catch {
      return badRequest('Invalid or oversized JSON body')
    }
    const parsed = validateInput(PublishMarketplaceVersionSchema, body)
    if ('error' in parsed) return badRequest(parsed.error)

    const { data: listing, error: listingError } = await supabaseAdmin
      .from(TABLES.workflow_marketplace_listings)
      .select('id, seller_org_id, slug, pricing_model, status')
      .eq('id', parsed.data.listingId)
      .maybeSingle()
    if (listingError) return badRequest('Could not look up the listing')
    const listingRow = listing as { id: string; seller_org_id: string; slug: string; pricing_model: 'free' | 'one_time'; status: string } | null
    if (!listingRow) return badRequest('Listing not found')

    const { data: version } = await supabaseAdmin
      .from(TABLES.marketplace_listing_versions)
      .select('id, listing_id, review_status, checksum_sha256')
      .eq('id', parsed.data.versionId)
      .eq('listing_id', listingRow.id)
      .maybeSingle()
    const versionRow = version as { id: string; review_status: string; checksum_sha256: string } | null
    if (!versionRow) return badRequest('That version does not belong to this listing')

    const decision = decidePublishAuthorization({
      listingSellerOrgId: listingRow.seller_org_id,
      callerOrgId: ctx.orgId,
      callerRole: ctx.role,
      callerEmail: ctx.email,
      pricingModel: listingRow.pricing_model,
    })
    if (!decision.allowed) return forbidden(decision.reason)

    // Approval always promotes the artifact the reviewers saw: the checksum
    // is locked in the promotion RPC, and the install path re-verifies it.
    const { error } = await supabaseAdmin.rpc('publish_marketplace_listing_version', {
      p_listing_id: listingRow.id,
      p_version_id: versionRow.id,
      p_approve: parsed.data.approve,
      p_actor_id: ctx.userId,
      p_notes: parsed.data.notes ?? null,
    })
    if (error) {
      log.error({ err: error, listingId: listingRow.id }, 'Marketplace publish RPC failed')
      return badRequest('Could not update the listing version')
    }
    try {
      await writeAuditLog({
        orgId: ctx.orgId,
        userId: ctx.userId,
        action: parsed.data.approve ? 'marketplace_listing_published' : 'marketplace_listing_rejected',
        resourceType: 'workflow_marketplace_listing',
        resourceId: listingRow.id,
        metadata: { versionId: versionRow.id, slug: listingRow.slug, reviewer: decision.reviewer },
      })
    } catch (auditError) {
      log.warn({ err: auditError }, 'Marketplace publish audit write failed')
    }
    return ok({ published: parsed.data.approve === true, versionId: versionRow.id })
  },
})
