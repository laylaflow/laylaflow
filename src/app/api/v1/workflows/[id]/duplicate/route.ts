import crypto from 'node:crypto'
import { createHandlers, ok, notFound, serverError, verifyOrgAccess, requireOrgRole } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'

const handlers = createHandlers({
  async POST(_req, ctx, params) {
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied
    const id = params.id
    const workflow = await verifyOrgAccess(TABLES.workflows, id, ctx.orgId)
    if (!workflow) return notFound('Workflow not found')

    const newId = `wf-${crypto.randomUUID()}`
    const { data, error } = await supabaseAdmin.rpc('create_workflow_with_version', {
      p_workflow_id: newId,
      p_project_id: String(workflow.project_id),
      p_name: `${String(workflow.name)} (Copy)`,
      p_description: String(workflow.description || ''),
      p_definition: workflow.definition,
      p_is_valid: Boolean(workflow.is_valid),
      p_validation_errors: workflow.validation_errors || [],
      p_user_id: ctx.userId,
      p_actor_user_id: ctx.userId,
    })
    if (error || !data) return serverError('Failed to duplicate workflow')
    return ok(data)
  },
})

export const { POST } = handlers
