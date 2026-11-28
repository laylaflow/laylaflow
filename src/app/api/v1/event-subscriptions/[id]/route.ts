import { createHandlers, ok, badRequest, notFound, serverError, verifyOrgAccess, requireOrgRole } from '@/lib/api-handler'
import { requestLogger } from '@/lib/logger'
import {
  getSubscription,
  updateSubscription,
  deleteSubscription,
} from '@/services/event-subscription-service'

/**
 * GET /api/v1/event-subscriptions/[id]
 *
 * Read one subscription (safe fields only).
 */
const handlers = createHandlers({
  async GET(req, ctx, params) {
    const log = requestLogger(req, ctx)
    const id = params.id
    // org-scoped gate: an id from another organization resolves to nothing.
    const subscription = await verifyOrgAccess('event_subscriptions', id, ctx.orgId)
    if (!subscription) return notFound('Subscription not found')
    const safe = await getSubscription(id, ctx.orgId)
    if (!safe) return notFound('Subscription not found')
    log.info({ subscriptionId: id }, 'Fetched event subscription')
    return ok({ subscription: safe })
  },

  /**
   * PATCH /api/v1/event-subscriptions/[id]
   *
   * Update name, endpointUrl, eventTypes, or status. Status accepts only
   * 'active' (resume — clears the failure streak) and 'disabled'; 'paused'
   * is system-managed after sustained delivery failures.
   */
  async PATCH(req, ctx, params) {
    const log = requestLogger(req, ctx)
    const denial = requireOrgRole(ctx, ['owner', 'admin'])
    if (denial) return denial
    const id = params.id
    const subscription = await verifyOrgAccess('event_subscriptions', id, ctx.orgId)
    if (!subscription) return notFound('Subscription not found')

    let body: unknown
    try { body = await req.json() } catch { return badRequest('Invalid JSON body') }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return badRequest('Invalid JSON body')
    const input = body as Record<string, unknown>

    const updates: Record<string, unknown> = {}
    if (input.name !== undefined) updates.name = input.name
    if (input.endpointUrl !== undefined) updates.endpointUrl = input.endpointUrl
    if (input.eventTypes !== undefined) updates.eventTypes = input.eventTypes
    if (input.status !== undefined) updates.status = input.status

    const result = await updateSubscription(id, ctx.orgId, updates)
    if (!result.ok) {
      if (result.status === 404) return notFound(result.message)
      if (result.status === 500) return serverError(result.message)
      return badRequest(result.message)
    }
    log.info({ subscriptionId: id }, 'Updated event subscription')
    return ok({ subscription: result.subscription })
  },

  /**
   * DELETE /api/v1/event-subscriptions/[id]
   *
   * Delete the subscription; delivery history cascades.
   */
  async DELETE(req, ctx, params) {
    const log = requestLogger(req, ctx)
    const denial = requireOrgRole(ctx, ['owner', 'admin'])
    if (denial) return denial
    const id = params.id
    const subscription = await verifyOrgAccess('event_subscriptions', id, ctx.orgId)
    if (!subscription) return notFound('Subscription not found')
    const deleted = await deleteSubscription(id, ctx.orgId)
    if (!deleted) return serverError('Failed to delete subscription')
    log.info({ subscriptionId: id }, 'Deleted event subscription')
    return ok({ deleted: true })
  },
})

export const { GET, PATCH, DELETE } = handlers
