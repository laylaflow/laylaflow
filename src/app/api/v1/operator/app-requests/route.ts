import { badRequest, createHandlers, notFound, ok, serverError } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import logger from '@/lib/logger'
import { isPlatformOperator } from '@/lib/operator'
import { APP_REQUEST_STATUSES, appRequestKey, escapeIlike, groupAppRequests, type AppRequestRow, type AppRequestStatus } from '@/services/app-request-insights'
import { readBoundedRequestJson } from '@/services/http-utils'

const MAX_ROWS = 5000

/**
 * Platform operator view of "Request this app" demand across all organizations.
 * Anyone who is not a named operator gets the same 404 as a route that does not exist.
 */
export const { GET, PATCH } = createHandlers({
  async GET(req, ctx) {
    if (!isPlatformOperator(ctx.email)) return notFound()
    const range = new URL(req.url).searchParams.get('range') === 'all' ? 'all' : '30d'
    let query = supabaseAdmin.from(TABLES.app_requests)
      .select('id, org_id, query, note, status, created_at')
      .order('created_at', { ascending: false })
      .limit(MAX_ROWS)
    if (range === '30d') query = query.gte('created_at', new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString())
    const { data, error } = await query
    if (error) { logger.error({ error }, 'App request list failed'); return serverError('Could not load app requests') }
    const rows = (data ?? []) as AppRequestRow[]
    return ok({ range, groups: groupAppRequests(rows), totalRequests: rows.length, truncated: rows.length >= MAX_ROWS })
  },

  async PATCH(req, ctx) {
    if (!isPlatformOperator(ctx.email)) return notFound()
    let body: Record<string, unknown>
    try { body = (await readBoundedRequestJson(req, 2 * 1024)) as Record<string, unknown> } catch { return badRequest('Invalid or oversized JSON body') }
    const name = typeof body.name === 'string' ? appRequestKey(body.name) : ''
    const status = body.status as AppRequestStatus
    if (!name || name.length > 120) return badRequest('name is required')
    if (!APP_REQUEST_STATUSES.includes(status)) return badRequest('status must be open, built or declined')
    const { error } = await supabaseAdmin.from(TABLES.app_requests)
      .update({ status, status_updated_at: new Date().toISOString() })
      .ilike('query', escapeIlike(name))
    if (error) { logger.error({ error }, 'App request status update failed'); return serverError('Could not update the request') }
    return ok({ updated: true })
  },
})
