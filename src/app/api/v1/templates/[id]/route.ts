import { createHandlers, ok, notFound, serverError, requireOrgRole } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'

/** Deletes one of this organization's own saved templates. Public and other organizations' templates are never touched. */
export const { DELETE } = createHandlers({
  async DELETE(_req, ctx, params) {
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied
    const { data, error } = await supabaseAdmin.from(TABLES.workflow_templates).delete().eq('id', params.id).eq('org_id', ctx.orgId).select('id')
    if (error) return serverError('Failed to delete template')
    if (!data || data.length === 0) return notFound('Template not found')
    return ok({ deleted: true })
  },
})
