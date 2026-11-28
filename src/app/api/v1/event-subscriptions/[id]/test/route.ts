import { createHandlers, ok, notFound, serverError, badRequest, rateLimited, verifyOrgAccess, requireOrgRole } from '@/lib/api-handler'
import { requestLogger } from '@/lib/logger'
import { sendTestEvent } from '@/services/event-subscription-service'

/**
 * POST /api/v1/event-subscriptions/[id]/test
 *
 * Send a `subscription.test` event to this subscription's endpoint. The
 * delivery bypasses the eventTypes filter (that is its purpose: prove the
 * endpoint and signature verification work) and is capped per subscription
 * per hour in the service.
 */
const handlers = createHandlers({
  async POST(req, ctx, params) {
    const log = requestLogger(req, ctx)
    const denial = requireOrgRole(ctx, ['owner', 'admin'])
    if (denial) return denial
    const id = params.id
    const subscription = await verifyOrgAccess('event_subscriptions', id, ctx.orgId)
    if (!subscription) return notFound('Subscription not found')

    const result = await sendTestEvent(id, ctx.orgId)
    if (!result.ok) {
      if (result.status === 404) return notFound(result.message)
      if (result.status === 429) return rateLimited(3600)
      if (result.status === 400) return badRequest(result.message)
      return serverError(result.message)
    }
    log.info({ subscriptionId: id, deliveryId: result.deliveryId }, 'Queued subscription test event')
    return ok({ deliveryId: result.deliveryId, sent: true })
  },
})

export const { POST } = handlers
