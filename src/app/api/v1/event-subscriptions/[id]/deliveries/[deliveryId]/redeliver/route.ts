import { createHandlers, ok, notFound, badRequest, serverError, verifyOrgAccess, requireOrgRole } from '@/lib/api-handler'
import { requestLogger } from '@/lib/logger'
import { redeliverDelivery } from '@/services/event-subscription-service'

/**
 * POST /api/v1/event-subscriptions/[id]/deliveries/[deliveryId]/redeliver
 *
 * Requeue a failed or dead-lettered delivery. Delivered, pending and
 * in-flight deliveries are rejected: the envelope is immutable and already
 * acknowledged deliveries are not re-sent through this path.
 */
const handlers = createHandlers({
  async POST(req, ctx, params) {
    const log = requestLogger(req, ctx)
    const denial = requireOrgRole(ctx, ['owner', 'admin'])
    if (denial) return denial
    const subscriptionId = params.id
    const deliveryId = params.deliveryId

    const subscription = await verifyOrgAccess('event_subscriptions', subscriptionId, ctx.orgId)
    if (!subscription) return notFound('Subscription not found')

    const result = await redeliverDelivery(subscriptionId, deliveryId, ctx.orgId)
    if (!result.ok) {
      if (result.status === 404) return notFound(result.message)
      if (result.status === 400) return badRequest(result.message)
      return serverError(result.message)
    }
    log.info({ subscriptionId, deliveryId }, 'Requeued event delivery')
    return ok({ redelivered: true })
  },
})

export const { POST } = handlers
