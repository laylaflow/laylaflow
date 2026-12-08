import { createHandlers, ok, badRequest, serverError, requireOrgRole } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { exportWorkflowsToGit } from '@/services/git-sync'
import { readBoundedRequestJson } from '@/services/http-utils'
import { requestLogger } from '@/lib/logger'

/**
 * POST /api/v1/git-sync/export
 *
 * Pushes the org's valid workflows to the configured GitHub repository as one
 * atomic commit. Body (optional):
 *   { workflowIds?: string[] }  — restrict the export to specific workflows;
 *                                 omitted means every valid workflow (capped).
 */
const handlers = createHandlers({
  async POST(req, ctx) {
    const log = requestLogger(req, ctx)
    const denial = requireOrgRole(ctx, ['owner', 'admin']); if (denial) return denial

    let body: Record<string, unknown> = {}
    try {
      const raw = await readBoundedRequestJson(req, 32 * 1024)
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) body = raw as Record<string, unknown>
    } catch {
      return badRequest('Invalid or oversized JSON body')
    }

    let workflowIds: string[] | undefined
    if (body.workflowIds !== undefined) {
      if (!Array.isArray(body.workflowIds) || body.workflowIds.some(id => typeof id !== 'string')) {
        return badRequest('workflowIds must be an array of workflow ids')
      }
      workflowIds = (body.workflowIds as string[]).slice(0, 200)
    }

    const { data: connection } = await supabaseAdmin
      .from(TABLES.git_sync_connections)
      .select('id')
      .eq('org_id', ctx.orgId)
      .maybeSingle()
    if (!connection) return badRequest('No Git Sync connection configured for this organization')

    const result = await exportWorkflowsToGit({
      orgId: ctx.orgId,
      userId: ctx.userId,
      connectionId: String(connection.id),
      workflowIds,
      appUrl: process.env.NEXT_PUBLIC_APP_URL,
    })
    if (!result.ok) {
      log.warn({ orgId: ctx.orgId, error: result.error }, 'Git Sync export failed')
      return serverError(result.error ?? 'Git Sync export failed')
    }
    log.info({ orgId: ctx.orgId, count: result.workflowCount, commit: result.commitSha }, 'Git Sync export committed')
    return ok({ workflowCount: result.workflowCount, commitSha: result.commitSha, report: result.report })
  },
})

export const { POST } = handlers
