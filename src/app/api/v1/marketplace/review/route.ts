import { createHandlers, badRequest, ok, forbidden } from '@/lib/api-handler'
import { isMarketplaceReviewer, reviewConnectorSubmission } from '@/services/marketplace-service'

/**
 * POST /api/v1/marketplace/review
 *
 * Platform-reviewer-only: approve or reject a connector submission. An organisation
 * role is NOT enough (every user owns their own org); the caller must be listed in
 * MARKETPLACE_REVIEWER_USER_IDS. Only connectors in 'submitted' or 'reviewing' state
 * can be reviewed.
 *
 * Body:
 *   { connectorId, approved: boolean, reviewNotes?: string }
 */

const handlers = createHandlers({
  async POST(req, ctx) {
    if (!isMarketplaceReviewer(ctx.userId)) return forbidden('Marketplace review is restricted to platform reviewers')

    let body: Record<string, unknown>
    try { body = await req.json() } catch { return badRequest('Invalid JSON body') }

    const connectorId = typeof body.connectorId === 'string' ? body.connectorId : ''
    const approved = typeof body.approved === 'boolean' ? body.approved : false
    const reviewNotes = typeof body.reviewNotes === 'string' ? body.reviewNotes : undefined

    if (!connectorId) return badRequest('connectorId is required')

    const result = await reviewConnectorSubmission({
      connectorId,
      reviewerId: ctx.userId,
      approved,
      reviewNotes,
    })

    if (!result.success) {
      return badRequest(result.error ?? 'Review failed')
    }

    return ok({ message: approved ? 'Connector approved and published' : 'Connector rejected', listingId: result.listingId })
  },
})

export const { POST } = handlers
