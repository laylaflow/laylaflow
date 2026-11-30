import { badRequest, createHandlers, ok, rateLimited, requireOrgRole, serverError } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import logger from '@/lib/logger'
import { readBoundedRequestJson } from '@/services/http-utils'

export const APP_REQUESTS_PER_USER_PER_DAY = 20

/**
 * "Request this app": a signed-in member tells us which app or step they could not find in the
 * picker. Stored for the team to read; a per-user daily cap keeps it from being used to flood.
 */
export const { POST } = createHandlers({
  async POST(req, ctx) {
    const denied = requireOrgRole(ctx, ['owner', 'admin', 'member'])
    if (denied) return denied

    let body: Record<string, unknown>
    try { body = (await readBoundedRequestJson(req, 4 * 1024)) as Record<string, unknown> } catch { return badRequest('Invalid or oversized JSON body') }
    const query = typeof body.query === 'string' ? body.query.replace(/\s+/g, ' ').trim() : ''
    const note = typeof body.note === 'string' ? body.note.trim() : ''
    if (!query) return badRequest('Tell us which app or step you were looking for.')
    if (query.length > 120) return badRequest('The app name is too long (120 characters max).')
    if (note.length > 1000) return badRequest('The note is too long (1000 characters max).')

    const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()
    const { count, error: countError } = await supabaseAdmin.from(TABLES.app_requests)
      .select('id', { count: 'exact', head: true })
      .eq('org_id', ctx.orgId).eq('user_id', ctx.userId).gte('created_at', since)
    if (countError) return serverError('Could not save your request')
    if ((count ?? 0) >= APP_REQUESTS_PER_USER_PER_DAY) return rateLimited(3600)

    const { error } = await supabaseAdmin.from(TABLES.app_requests).insert({ org_id: ctx.orgId, user_id: ctx.userId, query, note })
    if (error) { logger.error({ error }, 'App request save failed'); return serverError('Could not save your request') }
    return ok({ saved: true })
  },
})
