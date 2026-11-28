import { z } from 'zod'
import { createHandlers, ok, badRequest, forbidden, notFound, serverError, requireOrgRole } from '@/lib/api-handler'
import { supabaseAdmin } from '@/lib/db'
import { readBoundedRequestJson } from '@/services/http-utils'
import { requestLogger } from '@/lib/logger'

/**
 * GET   /api/v1/virtual-office/controls  → run controls + 24h health summary (any member)
 * PATCH /api/v1/virtual-office/controls  → pause/resume the office, set the per-workflow cap (owner/admin)
 *
 * Pausing stops NEW runs (manual, webhook, schedule, RSS); runs already in flight finish.
 */
const PatchSchema = z.object({
  paused: z.boolean().optional(),
  maxConcurrentRunsPerWorkflow: z.number().int().min(1).max(50).optional(),
}).strict().refine(v => v.paused !== undefined || v.maxConcurrentRunsPerWorkflow !== undefined, 'Nothing to update')

const DAY_MS = 24 * 60 * 60 * 1000

const handlers = createHandlers({
  async GET(req, ctx) {
    const denied = requireOrgRole(ctx, ['owner', 'admin', 'member']); if (denied) return denied
    const log = requestLogger(req, ctx)
    const since = new Date(Date.now() - DAY_MS).toISOString()
    const [officeRes, runsRes] = await Promise.all([
      supabaseAdmin.from('virtual_offices')
        .select('runs_paused_at,max_concurrent_runs_per_workflow').eq('org_id', ctx.orgId).maybeSingle(),
      supabaseAdmin.from('virtual_office_runs')
        .select('status,error_code,created_at').eq('org_id', ctx.orgId).gte('created_at', since)
        .order('created_at', { ascending: false }).limit(1000),
    ])
    if (officeRes.error || runsRes.error) {
      log.error({ error: officeRes.error || runsRes.error }, 'Office controls lookup failed')
      return serverError('Could not load office controls')
    }
    const runs = runsRes.data || []
    const count = (status: string) => runs.filter(r => r.status === status).length
    const queued = runs.filter(r => r.status === 'queued')
    const oldestQueuedMs = queued.length
      ? Date.now() - Math.min(...queued.map(r => new Date(String(r.created_at)).getTime()))
      : 0
    const failureReasons = new Map<string, number>()
    for (const r of runs) {
      if ((r.status === 'failed' || r.status === 'outcome_unknown') && r.error_code) {
        failureReasons.set(String(r.error_code), (failureReasons.get(String(r.error_code)) || 0) + 1)
      }
    }
    const finished = count('completed') + count('failed') + count('outcome_unknown')
    return ok({
      paused: Boolean(officeRes.data?.runs_paused_at),
      pausedAt: officeRes.data?.runs_paused_at ?? null,
      maxConcurrentRunsPerWorkflow: Number(officeRes.data?.max_concurrent_runs_per_workflow ?? 5),
      health: {
        windowHours: 24,
        total: runs.length,
        completed: count('completed'),
        failed: count('failed'),
        needsCheck: count('outcome_unknown'),
        running: count('running'),
        queued: queued.length,
        waitingApproval: count('waiting_approval'),
        successRate: finished > 0 ? Math.round((count('completed') / finished) * 100) : null,
        oldestQueuedSeconds: Math.round(oldestQueuedMs / 1000),
        topFailures: [...failureReasons.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3)
          .map(([code, n]) => ({ code, count: n })),
        truncated: runs.length >= 1000,
      },
    })
  },

  async PATCH(req, ctx) {
    if (ctx.apiTokenId) return forbidden('Office controls require an interactive user session')
    const denied = requireOrgRole(ctx, ['owner', 'admin']); if (denied) return denied
    const log = requestLogger(req, ctx)
    let body: unknown
    try { body = await readBoundedRequestJson(req, 4 * 1024) }
    catch { return badRequest('Invalid or oversized JSON body') }
    const parsed = PatchSchema.safeParse(body)
    if (!parsed.success) return badRequest('Invalid office controls', parsed.error.flatten())

    const update: Record<string, unknown> = {}
    if (parsed.data.paused !== undefined) {
      update.runs_paused_at = parsed.data.paused ? new Date().toISOString() : null
      update.runs_paused_by = parsed.data.paused ? ctx.userId : null
    }
    if (parsed.data.maxConcurrentRunsPerWorkflow !== undefined) {
      update.max_concurrent_runs_per_workflow = parsed.data.maxConcurrentRunsPerWorkflow
    }
    const { data, error } = await supabaseAdmin.from('virtual_offices')
      .update(update).eq('org_id', ctx.orgId)
      .select('runs_paused_at,max_concurrent_runs_per_workflow').maybeSingle()
    if (error) {
      log.error({ error }, 'Office controls update failed')
      return serverError('Could not update office controls')
    }
    if (!data) return notFound('Virtual office not found')
    return ok({
      paused: Boolean(data.runs_paused_at),
      pausedAt: data.runs_paused_at,
      maxConcurrentRunsPerWorkflow: data.max_concurrent_runs_per_workflow,
    })
  },
})

export const { GET, PATCH } = handlers
