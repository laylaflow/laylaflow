import { createHandlers, serverError, ok, notFound, verifyOrgAccess, requireOrgRole } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'

const handlers = createHandlers({
  async GET(_req, ctx, params) {
    const resource = await verifyOrgAccess(TABLES.knowledge_base, params.id, ctx.orgId)
    if (!resource) return notFound('Knowledge base item not found')
    const row = resource as Record<string, unknown>
    const { data: chunks, error } = await supabaseAdmin
      .from(TABLES.knowledge_base)
      .select('id, document_id, project_id, source, source_path, chunk_index, chunk_count, content, status, created_at')
      .eq('project_id', row.project_id as string)
      .eq('document_id', row.document_id as string)
      .order('chunk_index', { ascending: true })
    if (error) return serverError('Failed to load knowledge-base document')
    return ok({ document: row, chunks: chunks || [] })
  },

  async DELETE(_req, ctx, params) {
    const denial = requireOrgRole(ctx, ['owner', 'admin']); if (denial) return denial
    const resource = await verifyOrgAccess(TABLES.knowledge_base, params.id, ctx.orgId)
    if (!resource) return notFound('Knowledge base item not found')

    const row = resource as Record<string, unknown>

    const { error } = await supabaseAdmin
      .from(TABLES.knowledge_base)
      .delete()
      .eq('project_id', row.project_id as string)
      .eq('document_id', row.document_id as string)
    if (error) return serverError('Failed to delete knowledge base item')
    return ok({ deleted: true })
  },
})

export const { GET, DELETE } = handlers
