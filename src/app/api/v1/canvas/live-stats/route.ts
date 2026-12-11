import { createHandlers, ok, getOrgProjectIds } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'

/**
 * GET /api/v1/canvas/live-stats
 *
 * Counts for the canvas header pill, scoped to the caller's org:
 * - running: executions currently in progress
 * - startedLastMinute: executions created in the last 60 seconds
 *
 * Read-only. Returns zeros when the org has no projects.
 */

const RUNNING_STATUSES = ['running', 'queued']

const handlers = createHandlers({
  async GET(_req, ctx) {
    const projectIds = await getOrgProjectIds(ctx.orgId)
    if (projectIds.length === 0) return ok({ running: 0, startedLastMinute: 0 })

    const since = new Date(Date.now() - 60_000).toISOString()
    const [running, recent] = await Promise.all([
      supabaseAdmin.from(TABLES.executions).select('id', { count: 'exact', head: true }).in('project_id', projectIds).in('status', RUNNING_STATUSES),
      supabaseAdmin.from(TABLES.executions).select('id', { count: 'exact', head: true }).in('project_id', projectIds).gte('created_at', since),
    ])
    if (running.error || recent.error) return ok({ running: 0, startedLastMinute: 0 })
    return ok({ running: running.count ?? 0, startedLastMinute: recent.count ?? 0 })
  },
})

export const { GET } = handlers
