import crypto from 'node:crypto'
import { createHandlers, ok, badRequest, serverError, requireOrgRole } from '@/lib/api-handler'
import { supabaseAdmin } from '@/lib/db'
import { getOrgProjectIds } from '@/lib/api-handler'

export const { POST } = createHandlers({
  async POST(req, ctx, params) {
    const denied = requireOrgRole(ctx, ['owner','admin'])
    if (denied) return denied
    const projectId = new URL(req.url).searchParams.get('projectId')
    if (!projectId || !(await getOrgProjectIds(ctx.orgId)).includes(projectId)) return badRequest('Valid projectId is required')
    let body: { name?: string } = {}
    // AUDIT fix: malformed JSON silently installed with a default name;
    // a 400 keeps the API contract explicit (same as every other POST).
    try { body = await req.json() } catch { return badRequest('Invalid JSON body') }
    const workflowId = `wf-${crypto.randomUUID()}`
    const { data, error } = await supabaseAdmin.rpc('install_workflow_template', { p_template_id: params.id, p_project_id: projectId, p_workflow_id: workflowId, p_name: String(body.name || 'Installed Template'), p_user_id: ctx.userId })
    if (error || !data) return serverError('Failed to install template')
    return ok(data)
  },
})
