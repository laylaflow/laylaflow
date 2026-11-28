/**
 * GET /api/v1/organizations/{id}/audit
 *
 * Lists the organization's audit trail with optional filters (user, action
 * prefix, resource, date range), newest first, paginated. Owners and admins
 * only, for their own organization. The sealed `metadata` column is never
 * selected; the hash-chain integrity check lives at /audit-chain.
 */
import { createHandlers, ok, badRequest, notFound, forbidden, rateLimited, serviceUnavailable, parsePagination, paginatedResponse } from '@/lib/api-handler'
import { checkRateLimit } from '@/services/rate-limiter'
import { readAuditLogPage } from '@/services/audit-log-read'
import { validateInput, AuditLogQuerySchema } from '@/lib/validations'
import { requestLogger } from '@/lib/logger'
import type { NextRequest } from 'next/server'

function auditFiltersFromQuery(url: URL): Record<string, string> {
  const filters: Record<string, string> = {}
  for (const key of ['userId', 'action', 'resourceType', 'resourceId', 'from', 'to'] as const) {
    const value = url.searchParams.get(key)
    if (value) filters[key] = value
  }
  return filters
}

const handlers = createHandlers({
  async GET(req: NextRequest, ctx, params) {
    const log = requestLogger(req, ctx)
    if (params.id !== ctx.orgId) return notFound('Organization not found')
    if (ctx.role !== 'owner' && ctx.role !== 'admin') return forbidden('Only owners and admins can read the audit log')

    try {
      const limit = await checkRateLimit(`audit-read:${ctx.userId}`, 30, 60_000)
      if (!limit.allowed) return rateLimited(Math.max(1, Math.ceil((limit.resetAt - Date.now()) / 1000)))
    } catch {
      return serviceUnavailable('The audit log is temporarily unavailable')
    }

    const url = new URL(req.url)
    const result = validateInput(AuditLogQuerySchema, auditFiltersFromQuery(url))
    if ('error' in result) {
      log.warn({ issues: result.issues }, 'Audit log query validation failed')
      return badRequest(result.error)
    }

    const { page, pageSize } = parsePagination(req)
    try {
      const events = await readAuditLogPage(ctx.orgId, {
        userId: result.data.userId,
        action: result.data.action,
        resourceType: result.data.resourceType,
        resourceId: result.data.resourceId,
        from: result.data.from,
        to: result.data.to,
        page,
        pageSize,
      })
      return ok(paginatedResponse(events.data, page, pageSize, events.total))
    } catch (err) {
      log.error({ err }, 'Audit log could not be read')
      return serviceUnavailable('Could not read the audit log. Try again later.')
    }
  },
})

export const { GET } = handlers
