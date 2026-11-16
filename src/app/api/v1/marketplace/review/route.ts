import { createHandlers, badRequest, ok, requireOrgRole } from '@/lib/api-handler'
import { reviewConnectorSubmission } from '@/services/marketplace-service'

/**
 * POST /api/v1/marketplace/review
 *
 * Admin-only: approve or reject a connector submission.
 *
 * Body:
 *   { connectorId, approved: boolean, reviewNotes?: string }
 */

const handlers = createHandlers({
  async POST(req, ctx) {
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied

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
