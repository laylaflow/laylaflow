import { createHandlers, ok, notFound, forbidden, rateLimited, serverError, serviceUnavailable } from '@/lib/api-handler'
import { checkRateLimit } from '@/services/rate-limiter'
import { verifyAuditChain } from '@/services/audit-log-chaining'
import { requestLogger } from '@/lib/logger'

/**
 * GET /api/v1/organizations/{id}/audit-chain
 *
 * Checks that the organization's audit log has not been changed or had entries removed: every
 * entry must link to the one before it and carry the hash of its own contents. Owners and admins
 * only, for their own organization. Reading the whole log is slow, so it is limited to a few
 * checks a minute per person.
 *
 * Returns { valid, totalEntries, brokenAtId?, brokenAtHash?, expectedHash? }. Entries written
 * before the chain was switched on carry no hash and are not part of the check.
 */
const handlers = createHandlers({
  async GET(req, ctx, params) {
    const log = requestLogger(req, ctx)
    if (params.id !== ctx.orgId) return notFound('Organization not found')
    if (ctx.role !== 'owner' && ctx.role !== 'admin') return forbidden('Only owners and admins can check the audit log')

    try {
      const limit = await checkRateLimit(`audit-chain:${ctx.userId}`, 5, 60_000)
      if (!limit.allowed) return rateLimited(Math.max(1, Math.ceil((limit.resetAt - Date.now()) / 1000)))
    } catch {
      return serviceUnavailable('The audit log check is temporarily unavailable')
    }

    try {
      const result = await verifyAuditChain(ctx.orgId)
      if (!result.valid) log.warn({ orgId: ctx.orgId, brokenAtId: result.brokenAtId }, 'Audit chain check found a break')
      return ok(result)
    } catch (err) {
      log.error({ err }, 'Audit chain check could not read the log')
      return serverError('Could not read the audit log. Try again later.')
    }
  },
})

export const { GET } = handlers
