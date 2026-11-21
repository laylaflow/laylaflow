import { createHandlers, ok, badRequest, notFound, serverError, requireOrgRole } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { requestLogger } from '@/lib/logger'

/**
 * GET /api/v1/git-sync/runs/{runId}/diff
 *
 * Returns the production-side PR diff payload that was recorded on the
 * git-sync run row at export time. Each export run records a per-workflow
 * diff in the report.diffs field; this route surfaces that diff for the
 * PR-review UI.
 *
 * Owner/admin only — the run reveals repository coordinates and
 * workflow names. The diff itself never includes decrypted credential
 * payloads (the service redacts secret-matching values before
 * serialization), but the risk deltas do surface which credentials a
 * node references, which is sensitive context.
 *
 * The diff is returned as-is from the run row; the route does not
 * re-compute it. If the run did not record a diff (e.g. an import run,
 * or a run that pre-dates this feature), the route returns 404 with a
 * clear message.
 */
const handlers = createHandlers({
  async GET(req, ctx, params) {
    const denial = requireOrgRole(ctx, ['owner', 'admin']); if (denial) return denial
    const log = requestLogger(req, ctx)
    const runId = params.runId
    if (!runId || runId.length > 100) return badRequest('runId is required and must be at most 100 characters')

    const { data: run, error } = await supabaseAdmin
      .from(TABLES.git_sync_runs)
      .select('id, org_id, direction, status, workflow_count, commit_sha, report, created_at')
      .eq('id', runId)
      .eq('org_id', ctx.orgId)
      .maybeSingle()
    if (error) {
      log.error({ error, runId }, 'Failed to load git-sync run for diff')
      return serverError('Failed to load git-sync run')
    }
    if (!run) return notFound('Git Sync run not found')
    if (String(run.direction) !== 'export') {
      return badRequest('Only export runs record a diff; import runs do not have one')
    }
    const report = run.report as Record<string, unknown> | null
    const diffs = report && Array.isArray(report.diffs) ? report.diffs : null
    if (!diffs || diffs.length === 0) {
      return notFound('No diff payload was recorded on this run (the run may pre-date the diff feature, or the export found no reviewable changes)')
    }
    log.info({ runId, diffCount: diffs.length }, 'Git Sync run diff retrieved')
    return ok({
      runId: String(run.id),
      direction: String(run.direction),
      status: String(run.status),
      workflowCount: Number(run.workflow_count ?? 0),
      commitSha: run.commit_sha ?? null,
      createdAt: run.created_at,
      diffs,
    })
  },
})

export const { GET } = handlers
