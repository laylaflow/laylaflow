import { createHandlers, forbidden, notFound, ok, requireOrgRole, serverError } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'

const handlers = createHandlers({
  async GET(_req, ctx, params) {
    const { data, error } = await supabaseAdmin.from(TABLES.workflow_snippets)
      .select('id,name,description,node_count,created_by,created_at,nodes,edges')
      .eq('id', params.id).eq('org_id', ctx.orgId).maybeSingle()
    if (error) return serverError('Failed to load snippet')
    if (!data) return notFound('Snippet not found')
    return ok(data)
  },

  async DELETE(_req, ctx, params) {
    const denial = requireOrgRole(ctx, ['owner', 'admin', 'member']); if (denial) return denial
    const { data: snippet, error: readError } = await supabaseAdmin.from(TABLES.workflow_snippets)
      .select('id,created_by').eq('id', params.id).eq('org_id', ctx.orgId).maybeSingle()
    if (readError) return serverError('Failed to load snippet')
    if (!snippet) return notFound('Snippet not found')
    // The author, or an owner or admin, may remove a shared snippet.
    if (String(snippet.created_by) !== ctx.userId && ctx.role !== 'owner' && ctx.role !== 'admin') return forbidden('Only the author or an admin can delete this snippet')
    const { error } = await supabaseAdmin.from(TABLES.workflow_snippets).delete().eq('id', params.id).eq('org_id', ctx.orgId)
    if (error) return serverError('Failed to delete snippet')
    return ok({ deleted: true })
  },
})

export const { GET, DELETE } = handlers
