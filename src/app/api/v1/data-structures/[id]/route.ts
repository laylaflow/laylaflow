import { createHandlers, ok, serverError, requireOrgRole } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'

/** DELETE /api/v1/data-structures/:id — remove a saved column set. Stores made from it keep their columns. */
const handlers = createHandlers({
  async DELETE(_req, ctx, params) {
    const denial = requireOrgRole(ctx, ['owner', 'admin']); if (denial) return denial
    const { error } = await supabaseAdmin.from(TABLES.data_structures).delete().eq('id', params.id).eq('org_id', ctx.orgId)
    if (error) return serverError('Failed to delete the data structure')
    return ok({ deleted: true })
  },
})

export const { DELETE } = handlers
