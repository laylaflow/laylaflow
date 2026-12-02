import { createHandlers, ok, badRequest, serverError, requireOrgRole } from '@/lib/api-handler'
import { validateVariableKey } from '@/lib/org-variables'
import { deleteOrgVariable } from '@/services/org-variables'

/** DELETE /api/v1/variables/:key — remove a variable. Workflows still using it get an empty value. */
const handlers = createHandlers({
  async DELETE(_req, ctx, params) {
    const denial = requireOrgRole(ctx, ['owner', 'admin']); if (denial) return denial
    const key = validateVariableKey(params.key); if (!key.ok) return badRequest(key.reason)
    try { await deleteOrgVariable(ctx.orgId, key.key); return ok({ deleted: true }) } catch { return serverError('Failed to delete the variable') }
  },
})

export const { DELETE } = handlers
