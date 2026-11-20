import { createHandlers, ok, badRequest, serverError, verifyOrgAccess, requireOrgRole, rateLimited, serviceUnavailable } from '@/lib/api-handler'
import { requestLogger } from '@/lib/logger'
import { checkRateLimit } from '@/services/rate-limiter'
import { getClientIp } from '@/lib/client-ip'
import logger from '@/lib/logger'
import { createSubscription, listSubscriptions } from '@/services/event-subscription-service'

const CREATE_LIMIT = 10
const CREATE_WINDOW_MS = 60 * 60 * 1000

/**
 * GET /api/v1/event-subscriptions
 *
 * List the org's native event subscriptions (safe fields only — the signing
 * secret is never readable). Optional `projectId` filter.
 *
 * POST /api/v1/event-subscriptions
 *
 * Create a subscription. Body: { projectId, name, endpointUrl, eventTypes }.
 * The signing secret is returned exactly once, in this response. Creation is
 * owner/admin only, rate limited per org+IP, and plan-limited in the service.
 */
const handlers = createHandlers({
  async GET(req, ctx) {
    const log = requestLogger(req, ctx)
    const url = new URL(req.url)
    const projectId = url.searchParams.get('projectId') || undefined
    if (projectId) {
      const project = await verifyOrgAccess('projects', projectId, ctx.orgId)
      if (!project) return badRequest('Unknown projectId for this organization')
    }
    const subscriptions = await listSubscriptions(ctx.orgId, projectId)
    log.info({ count: subscriptions.length }, 'Listed event subscriptions')
    return ok({ subscriptions })
  },

  async POST(req, ctx) {
    const log = requestLogger(req, ctx)
    const denial = requireOrgRole(ctx, ['owner', 'admin'])
    if (denial) return denial

    const ip = getClientIp(req.headers)
    let rate
    try {
      rate = await checkRateLimit(`event-subscription-create:${ctx.orgId}:${ip}`, CREATE_LIMIT, CREATE_WINDOW_MS)
    } catch (err) {
      logger.error({ err, ip }, 'Event subscription rate limiter unavailable')
      return serviceUnavailable('Service temporarily unavailable')
    }
    if (!rate.allowed) {
      return rateLimited(Math.ceil((rate.resetAt - Date.now()) / 1000))
    }

    let body: unknown
    try { body = await req.json() } catch { return badRequest('Invalid JSON body') }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return badRequest('Invalid JSON body')
    const input = body as Record<string, unknown>

    const projectId = typeof input.projectId === 'string' ? input.projectId.trim() : ''
    if (!projectId) return badRequest('projectId is required')
    const project = await verifyOrgAccess('projects', projectId, ctx.orgId)
    if (!project) return badRequest('Unknown projectId for this organization')

    const result = await createSubscription({
      orgId: ctx.orgId,
      projectId,
      userId: ctx.userId,
      name: input.name,
      endpointUrl: input.endpointUrl,
      eventTypes: input.eventTypes,
    })
    if (!result.ok) {
      if (result.status === 500) return serverError(result.message)
      return badRequest(result.message)
    }
    log.info({ subscriptionId: result.subscription.id, projectId }, 'Created event subscription')
    return ok({
      subscription: result.subscription,
      signingSecret: result.secret,
      secretNotice: 'Store this signing secret now — it is shown only once. Verify deliveries with the x-webhook-signature / x-webhook-timestamp headers.',
    })
  },
})

export const { GET, POST } = handlers
