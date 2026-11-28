import { createHandlers, ok, badRequest, serverError, requireOrgRole } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { planImportFromGit, importWorkflowsFromGit } from '@/services/git-sync'
import { readBoundedRequestJson } from '@/services/http-utils'
import { requestLogger } from '@/lib/logger'

/**
 * POST /api/v1/git-sync/import
 *
 * Pulls workflow export files from the configured GitHub repository.
 * Body (optional):
 *   { dryRun?: true }        — validate and report without writing anything.
 *   { projectId: string }    — required when applying: new workflows are
 *                              created in this project (must belong to the org).
 *                              Updates keep each workflow's own project.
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
    const dryRun = body.dryRun === true

    const { data: connection } = await supabaseAdmin
      .from(TABLES.git_sync_connections)
      .select('id')
      .eq('org_id', ctx.orgId)
      .maybeSingle()
    if (!connection) return badRequest('No Git Sync connection configured for this organization')

    if (dryRun) {
      const plan = await planImportFromGit({ orgId: ctx.orgId, connectionId: String(connection.id) })
      if (!plan.ok) return serverError(plan.error ?? 'Git Sync import plan failed')
      return ok({ dryRun: true, entries: plan.entries, issues: plan.issues, skipped: plan.skipped })
    }

    const projectId = typeof body.projectId === 'string' ? body.projectId.trim() : ''
    if (!projectId) return badRequest('projectId is required when applying an import: new workflows are created in that project')

    const result = await importWorkflowsFromGit({
      orgId: ctx.orgId,
      userId: ctx.userId,
      connectionId: String(connection.id),
      defaultProjectId: projectId,
    })
    if (!result.ok) {
      log.warn({ orgId: ctx.orgId, error: result.error }, 'Git Sync import failed')
      return serverError(result.error ?? 'Git Sync import failed')
    }
    log.info({ orgId: ctx.orgId, created: result.created.length, updated: result.updated.length }, 'Git Sync import applied')
    return ok({ created: result.created, updated: result.updated, failed: result.failed, issues: result.issues })
  },
})

export const { POST } = handlers
