import { tokenMayUseWorkflow } from '@/services/token-workflow-allowlist'
import { createHandlers, serverError, ok, notFound, badRequest, verifyOrgAccess, safeSingle, requireOrgRole, forbidden } from '@/lib/api-handler'
import { validateWorkflowDAG } from '@/services/dag-validator'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { readBoundedRequestJson } from '@/services/http-utils'

const handlers = createHandlers({
  async POST(req, ctx, params) {
    const denial = requireOrgRole(ctx, ['owner', 'admin']); if (denial) return denial
    const id = params.id
    const workflow = await verifyOrgAccess(TABLES.workflows, id, ctx.orgId)
    if (!(await tokenMayUseWorkflow(ctx, id))) return forbidden('This API token is not allowed to use this workflow')
    if (!workflow) return notFound('Workflow not found')

    let body: Record<string, unknown> = {}
    try {
      // A rollback body only carries a version number, but req.json()
      // buffers an unbounded body first; keep the byte limit consistent
      // with the other workflow definition routes (see knowledge-base/route.ts).
      body = await readBoundedRequestJson(req, 4 * 1024 * 1024)
    } catch {
      return badRequest('Invalid or oversized JSON body')
    }

    const targetVersion = Number(body.version)
    if (!Number.isInteger(targetVersion) || targetVersion < 1) return badRequest('Target version must be a positive integer')

    // Fetch the specific version
    const { data: version, error: verError } = await safeSingle(
      supabaseAdmin
        .from(TABLES.workflow_versions)
        .select('version, definition')
        .eq('workflow_id', id)
        .eq('version', targetVersion),
    )

    if (verError || !version) return notFound('Version not found')

    const definition = (version as Record<string, unknown>).definition as import('@/lib/types').WorkflowDefinition

    // Re-validate the DAG after rollback
    const validation = validateWorkflowDAG(definition)

    const nextVersion = ((workflow.version as number) || 0) + 1
    const { data: saved, error: saveError } = await supabaseAdmin.rpc('save_workflow_revision', {
      p_workflow_id: id,
      p_definition: definition,
      p_version: nextVersion,
      p_user_id: ctx.userId,
      p_actor_user_id: ctx.userId,
      p_is_active: Boolean(workflow.is_active) && validation.isValid,
      p_is_valid: validation.isValid,
      p_validation_errors: validation.errors,
    })
    if (saveError || !saved) return serverError('Failed to rollback workflow')

    return ok({
      version: nextVersion,
      restoredFromVersion: targetVersion,
      isValid: validation.isValid,
      errors: validation.errors,
      warnings: validation.warnings,
    })
  },
})

export const { POST } = handlers
