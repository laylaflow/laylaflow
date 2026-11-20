import { createHandlers, serverError, ok, notFound, verifyOrgAccess, requireOrgRole } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'

const handlers = createHandlers({
  async GET(_req, ctx, params) {
    const id = params.id
    const resource = await verifyOrgAccess(TABLES.credentials, id, ctx.orgId)
    if (!resource) return notFound('Credential not found')
    const { data, error } = await supabaseAdmin
      .from(TABLES.credentials)
      .select('id, project_id, integration_id, name, auth_type, is_valid, last_tested_at, last_error, created_at, updated_at')
      .eq('id', id)
      // Defense in depth: the gate above already proved org access; scope the
      // read to the gated resource's project so a re-keyed row can never be
      // fetched by id alone.
      .eq('project_id', resource.project_id as string)
      .maybeSingle()
    if (error || !data) return notFound('Credential not found')
    const response = ok(data)
    response.headers.set('Cache-Control', 'no-store, private')
    return response
  },

  async DELETE(_req, ctx, params) {
    const denial = requireOrgRole(ctx, ['owner', 'admin']); if (denial) return denial
    const id = params.id
    const resource = await verifyOrgAccess(TABLES.credentials, id, ctx.orgId)
    if (!resource) return notFound('Credential not found')

    const { error } = await supabaseAdmin.from(TABLES.credentials).delete()
      .eq('id', id)
      .eq('project_id', resource.project_id as string)
    if (error) return serverError('Failed to delete credential')
    return ok({ deleted: true })
  },
})

export const { GET, DELETE } = handlers
