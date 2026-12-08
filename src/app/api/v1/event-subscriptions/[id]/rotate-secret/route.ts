import { createHandlers, ok, notFound, serverError, verifyOrgAccess, requireOrgRole } from '@/lib/api-handler'
import { requestLogger } from '@/lib/logger'
import { rotateSubscriptionSecret } from '@/services/event-subscription-service'

/**
 * POST /api/v1/event-subscriptions/[id]/rotate-secret
 *
 * Generate a new signing secret and bump the secret version. The new secret
 * is returned exactly once. Deliveries signed after this call carry
 * `x-laylaflow-secret-version` so receivers can keep verifying in-flight
 * events with the previous secret during their rotation window.
 */
const handlers = createHandlers({
  async POST(req, ctx, params) {
    const log = requestLogger(req, ctx)
    const denial = requireOrgRole(ctx, ['owner', 'admin'])
    if (denial) return denial
    const id = params.id
    const subscription = await verifyOrgAccess('event_subscriptions', id, ctx.orgId)
    if (!subscription) return notFound('Subscription not found')

    const result = await rotateSubscriptionSecret(id, ctx.orgId)
    if (!result.ok) {
      if (result.status === 404) return notFound(result.message)
      return serverError(result.message)
    }
    log.info({ subscriptionId: id, secretVersion: result.secretVersion }, 'Rotated event subscription signing secret')
    return ok({
      signingSecret: result.secret,
      secretVersion: result.secretVersion,
      secretNotice: 'Store this signing secret now — it is shown only once.',
    })
  },
})

export const { POST } = handlers
