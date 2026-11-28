import { createHandlers, ok, notFound, badRequest, serverError, verifyOrgAccess, requireOrgRole, safeSingle } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { validateInput, UpdateProjectSchema } from '@/lib/validations'
import { requestLogger } from '@/lib/logger'

const handlers = createHandlers({
  async GET(_req, ctx, params) {
    const resource = await verifyOrgAccess(TABLES.projects, params.id, ctx.orgId)
    if (!resource) return notFound('Project not found')
    return ok(resource)
  },
  async PUT(req, ctx, params) {
    const denial = requireOrgRole(ctx, ['owner', 'admin']); if (denial) return denial
    const log = requestLogger(req, ctx)
    const resource = await verifyOrgAccess(TABLES.projects, params.id, ctx.orgId)
    if (!resource) return notFound('Project not found')
    let body: Record<string, unknown>
    try { body = await req.json() } catch { return badRequest('Invalid JSON body') }
    const result = validateInput(UpdateProjectSchema, body)
    if ('error' in result) return badRequest(result.error)
    if (result.data.name === undefined && result.data.description === undefined) return badRequest('No project fields to update')
    const { data, error } = await safeSingle(
      supabaseAdmin.from(TABLES.projects).update({ ...result.data, updated_at: new Date().toISOString() }).eq('id', params.id).select('id, name, description, org_id, settings, created_at, updated_at'),
    )
    if (error || !data) { log.error({ error, id: params.id }, 'Failed to update project'); return serverError('Failed to update project') }
    return ok(data)
  },
  async DELETE(req, ctx, params) {
    const denial = requireOrgRole(ctx, ['owner', 'admin']); if (denial) return denial
    const log = requestLogger(req, ctx)
    const resource = await verifyOrgAccess(TABLES.projects, params.id, ctx.orgId)
    if (!resource) return notFound('Project not found')
    const { error } = await supabaseAdmin.from(TABLES.projects).delete().eq('id', params.id)
    if (error) { log.error({ error, id: params.id }, 'Failed to delete project'); return serverError('Failed to delete project') }
    return ok({ deleted: true })
  },
})
export const { GET, PUT, DELETE } = handlers
