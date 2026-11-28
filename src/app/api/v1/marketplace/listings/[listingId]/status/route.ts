import { createHandlers, badRequest, forbidden, ok } from '@/lib/api-handler'
import { setListingStatus, isOrgAdminMember } from '@/services/marketplace-service'
import { resolvePlatformReviewer, evaluateListingAction, type ListingStatusAction } from '@/services/marketplace-trust'
import { supabaseAdmin } from '@/lib/db'
import { readBoundedRequestJson } from '@/services/http-utils'

/**
 * POST /api/v1/marketplace/listings/[listingId]/status — the listing
 * kill-switch, rollback and withdrawal mechanics (Track 4).
 *
 * Actions and who may perform them:
 *
 *   disable — PLATFORM REVIEWER only. Removes the listing from the
 *     catalog and disables every installed copy that carries the
 *     listing's provenance: a compromised connector stops running
 *     everywhere, immediately. This is the trust-tier asymmetry: the
 *     platform can reach into every org because it vouched for the
 *     listing; a publisher cannot.
 *   restore — PLATFORM REVIEWER only. Rolls a disabled listing back to
 *     the catalog after a drift check (the source connector must still
 *     match the frozen snapshot). Installed copies are NOT re-enabled —
 *     re-enabling them is an explicit per-org act.
 *   revoke  — PLATFORM REVIEWER or the PUBLISHER ORG's owner/admin.
 *     Terminal withdrawal. The publisher path leaves installed copies
 *     running (their orgs opted in and own their data); the platform
 *     path kills installed copies like disable does.
 *
 * The pre-Track-4 marketplace had 'disabled'/'revoked' statuses in its
 * type definitions but no route could ever reach them — an admin had no
 * way to pull a malicious listing after approval. This route closes
 * that gap; the transition matrix and authorization live in the pure
 * marketplace-trust module and are pinned by tests.
 *
 * Body:
 *   { action: 'disable' | 'restore' | 'revoke', reason? }
 */

const handlers = createHandlers({
  async POST(req, ctx, routeParams) {
    const params = (routeParams?.params ?? {}) as { listingId?: string }
    const listingId = typeof params.listingId === 'string' ? params.listingId : ''
    if (!listingId || listingId.length > 200) return badRequest('listingId is required')

    let body: Record<string, unknown>
    try { body = await readBoundedRequestJson(req, 16 * 1024) }
    catch { return badRequest('Invalid or oversized JSON body') }

    const action = body.action as ListingStatusAction
    if (action !== 'disable' && action !== 'restore' && action !== 'revoke') {
      return badRequest("action must be one of: 'disable', 'restore', 'revoke'")
    }
    const reason = typeof body.reason === 'string' && body.reason.length <= 500 ? body.reason.trim() : undefined

    // Identity resolution: platform reviewer (fail-closed allowlist) and
    // publisher-org admin (scoped to the listing's publisher org).
    const reviewerDecision = resolvePlatformReviewer(ctx.email)
    const isPlatformReviewer = reviewerDecision.isReviewer

    // Load the listing to resolve its publisher org. A missing listing
    // is indistinguishable downstream from an unauthorized one on
    // purpose — the caller learns nothing about listing existence.
    const { data: listing } = await supabaseAdmin
      .from('marketplace_listings')
      .select('id, publisher_org_id, status')
      .eq('id', listingId)
      .maybeSingle()
    if (!listing) return badRequest('Listing not found')

    const isPublisherOrgAdmin = (action === 'revoke' && !isPlatformReviewer)
      ? await isOrgAdminMember(ctx.userId, String(listing.publisher_org_id))
      : false

    // Pre-check the pure matrix so identity denials are precise (the
    // service re-checks — defense in depth). Status changes are always
    // person actions: API service tokens are denied.
    if (ctx.apiTokenId) {
      return forbidden('Listing status changes must be made by a signed-in person')
    }
    const precheck = evaluateListingAction({
      action,
      isPlatformReviewer,
      isPublisherOrgAdmin,
    })
    if (!precheck.allowed) return forbidden(precheck.reason)

    const result = await setListingStatus({
      listingId,
      action,
      actorUserId: ctx.userId,
      actorEmail: ctx.email,
      actorOrgId: ctx.orgId,
      isPlatformReviewer,
      isPublisherOrgAdmin,
      reason,
    })

    if (!result.success) {
      return badRequest(result.error ?? 'Status change failed')
    }

    return ok({
      message: `Listing ${result.fromStatus} → ${result.toStatus}`,
      fromStatus: result.fromStatus,
      toStatus: result.toStatus,
      disabledInstalledCopies: result.disabledInstalledCopies ?? 0,
    })
  },
})

export const { POST } = handlers
