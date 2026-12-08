import { createHandlers, ok, serverError, requireOrgRole, parseValidatedPagination } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { requestLogger } from '@/lib/logger'

/**
 * GET /api/v1/git-sync/runs — append-only audit history of Git Sync runs
 * (exports and imports), newest first. Owners/admins only: runs reveal
 * repository coordinates.
 */
const handlers = createHandlers({
  async GET(req, ctx) {
    const log = requestLogger(req, ctx)
    const denial = requireOrgRole(ctx, ['owner', 'admin']); if (denial) return denial

    const paginationResult = parseValidatedPagination(req, ['created_at'])
    if ('error' in paginationResult) return serverError('Invalid pagination')
    const pagination = paginationResult.data
    const page = pagination.page
    const pageSize = pagination.limit

    const { data: runs, count, error } = await supabaseAdmin
      .from(TABLES.git_sync_runs)
      .select('id, org_id, connection_id, direction, status, workflow_count, commit_sha, error, report, created_by, created_at', { count: 'exact' })
      .eq('org_id', ctx.orgId)
      .order('created_at', { ascending: false })
      .range((page - 1) * pageSize, page * pageSize - 1)
    if (error) {
      log.error({ error, orgId: ctx.orgId }, 'Failed to list Git Sync runs')
      return serverError('Failed to list Git Sync runs')
    }
    return ok({ data: runs ?? [], page, pageSize, total: count ?? 0 })
  },
})

export const { GET } = handlers
