import { createHandlers, badRequest, forbidden, ok } from '@/lib/api-handler'
import { reviewConnectorSubmission } from '@/services/marketplace-service'
import { resolvePlatformReviewer, resolveApprovalTrustTier } from '@/services/marketplace-trust'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { writeAuditLog } from '@/services/audit-log'
import { readBoundedRequestJson } from '@/services/http-utils'

/**
 * POST /api/v1/marketplace/review — platform review of a marketplace
 * submission (Track 4).
 *
 * Authorization is NOT the caller's org role. The pre-Track-4 route
 * gated on the caller's own org admin role and then approved any
 * connector by id — any org admin could approve their own org's
 * submission, which collapses the review boundary the marketplace
 * depends on. The trust boundary is now:
 *
 *   1. Platform reviewer: the caller's verified email must be on the
 *      LAYLAFLOW_MARKETPLACE_REVIEWERS allowlist (fail-closed — unset
 *      env means nobody can review, so a misconfigured environment
 *      freezes the marketplace instead of opening it).
 *   2. Reviewer independence: the reviewer must not be a member of the
 *      publisher's organization — checked against organization_members
 *      before anything is decided, and re-checked in the service.
 *   3. Approval re-validates the manifest (the publisher may have
 *      edited the connector after submitting) and freezes the listing:
 *      operations, base URL, auth type, the staged immutable semver,
 *      trust tier, security evidence and the Track 3 side-effect
 *      classification. Any prior published listing is superseded.
 *
 * The decision is written to the tamper-evident audit log regardless of
 * the outcome path (approved / rejected).
 *
 * Body:
 *   { connectorId, approved: boolean, reviewNotes?, trustTier? }
 */

const handlers = createHandlers({
  async POST(req, ctx) {
    let body: Record<string, unknown>
    try { body = await readBoundedRequestJson(req, 64 * 1024) }
    catch { return badRequest('Invalid or oversized JSON body') }

    const reviewerDecision = resolvePlatformReviewer(ctx.email)
    if (!reviewerDecision.isReviewer) {
      return forbidden(`Marketplace review requires a platform reviewer: ${reviewerDecision.reason}`)
    }

    const connectorId = typeof body.connectorId === 'string' ? body.connectorId : ''
    const approved = typeof body.approved === 'boolean' ? body.approved : false
    const reviewNotes = typeof body.reviewNotes === 'string' && body.reviewNotes.length <= 2000
      ? body.reviewNotes
      : undefined
    const tierDecision = resolveApprovalTrustTier(body.trustTier)
    if ('error' in tierDecision) return badRequest(tierDecision.error)

    if (!connectorId) return badRequest('connectorId is required')

    // Independence: the reviewer must not belong to the publisher's org.
    // Resolved here so the denial is immediate and precise; the service
    // re-checks (defense in depth) before writing.
    const { data: connector } = await supabaseAdmin
      .from(TABLES.custom_connectors)
      .select('id, org_id')
      .eq('id', connectorId)
      .maybeSingle()
    if (!connector) return badRequest('Connector not found')

    const { data: membership } = await supabaseAdmin
      .from(TABLES.organization_members)
      .select('id, role, status')
      .eq('user_id', ctx.userId)
      .eq('org_id', connector.org_id)
      .maybeSingle()
    if (membership) {
      return forbidden('A platform reviewer cannot review a submission from their own organization')
    }

    const result = await reviewConnectorSubmission({
      connectorId,
      reviewerId: ctx.userId,
      reviewerEmail: ctx.email,
      approved,
      reviewNotes,
      trustTier: 'tier' in tierDecision ? tierDecision.tier : undefined,
    })

    // Audit the decision regardless of outcome (failures never fail the
    // request; the service logs its own rows for its internal paths).
    try {
      await writeAuditLog({
        orgId: ctx.orgId,
        userId: ctx.userId,
        action: approved ? 'marketplace.approved' : 'marketplace.rejected',
        resourceType: 'marketplace_submission',
        resourceId: connectorId,
        metadata: {
          publisherOrgId: connector.org_id,
          approved,
          trustTier: 'tier' in tierDecision ? tierDecision.tier : null,
          listingId: result.listingId ?? null,
          semver: result.semver ?? null,
          serviceError: result.success ? null : result.error ?? null,
        },
      })
    } catch {
      // Audit write failures are logged by the audit writer.
    }

    if (!result.success) {
      return badRequest(result.error ?? 'Review failed', result.errors)
    }

    return ok({
      message: approved ? 'Connector approved and published' : 'Connector rejected',
      listingId: result.listingId,
      semver: result.semver,
      trustTier: result.trustTier,
    })
  },
})

export const { POST } = handlers
