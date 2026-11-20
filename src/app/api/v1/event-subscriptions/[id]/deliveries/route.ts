import { createHandlers, ok, notFound, verifyOrgAccess, parsePagination } from '@/lib/api-handler'
import { requestLogger } from '@/lib/logger'
import { listSubscriptionDeliveries } from '@/services/event-subscription-service'

/**
 * GET /api/v1/event-subscriptions/[id]/deliveries
 *
 * Delivery ledger for one subscription, newest first. Records the event
 * type, dedupe event id, status, attempt count and last response — never the
 * payload body (envelopes carry org data; the ledger is for operations).
 */
const handlers = createHandlers({
  async GET(req, ctx, params) {
    const log = requestLogger(req, ctx)
    const id = params.id
    const subscription = await verifyOrgAccess('event_subscriptions', id, ctx.orgId)
    if (!subscription) return notFound('Subscription not found')

    const { page, pageSize } = parsePagination(req)
    const offset = (page - 1) * pageSize

    const deliveries = await listSubscriptionDeliveries(id, ctx.orgId, { limit: pageSize, offset })
    log.info({ subscriptionId: id, count: deliveries.length }, 'Listed event deliveries')
    const response = ok({ deliveries, page, pageSize })
    response.headers.set('Cache-Control', 'no-store')
    return response
  },
})

export const { GET } = handlers
