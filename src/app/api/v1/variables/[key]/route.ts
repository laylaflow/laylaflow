import { createHandlers, ok, badRequest, serverError, requireOrgRole } from '@/lib/api-handler'
import { validateVariableKey, validateVariableEnvironment } from '@/lib/org-variables'
import { deleteOrgVariable } from '@/services/org-variables'

/** DELETE /api/v1/variables/:key[?environment=test] — remove a variable (one environment's value with ?environment=, otherwise every value). Workflows still using it get an empty value. */
const handlers = createHandlers({
  async DELETE(req, ctx, params) {
    const denial = requireOrgRole(ctx, ['owner', 'admin']); if (denial) return denial
    const key = validateVariableKey(params.key); if (!key.ok) return badRequest(key.reason)
    const raw = new URL(req.url).searchParams.get('environment')
    const environment = raw ? validateVariableEnvironment(raw) : null
    if (environment && !environment.ok) return badRequest(environment.reason)
    try { await deleteOrgVariable(ctx.orgId, key.key, environment?.ok ? environment.environment : undefined); return ok({ deleted: true }) } catch { return serverError('Failed to delete the variable') }
  },
})

export const { DELETE } = handlers
