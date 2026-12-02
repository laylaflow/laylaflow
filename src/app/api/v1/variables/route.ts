import { createHandlers, ok, badRequest, serverError, requireOrgRole } from '@/lib/api-handler'
import { validateVariableKey, validateVariableValue, VARIABLE_MAX_DESCRIPTION_LENGTH } from '@/lib/org-variables'
import { listOrgVariables, upsertOrgVariable } from '@/services/org-variables'
import { readBoundedRequestJson } from '@/services/http-utils'

/**
 * GET /api/v1/variables — the organization's variables (plain text, readable by every member).
 * PUT /api/v1/variables — create or change one: { key, value, description? }. Owners and admins only.
 * Workflows read them as {{vars.NAME}}. Never store passwords or keys here; use credentials.
 */
const handlers = createHandlers({
  async GET(_req, ctx) {
    try { return ok({ variables: await listOrgVariables(ctx.orgId) }) } catch { return serverError('Failed to list variables') }
  },

  async PUT(req, ctx) {
    const denial = requireOrgRole(ctx, ['owner', 'admin']); if (denial) return denial
    let body: Record<string, unknown>
    try { body = await readBoundedRequestJson(req, 8 * 1024) } catch { return badRequest('Invalid or oversized JSON body') }
    const key = validateVariableKey(body.key); if (!key.ok) return badRequest(key.reason)
    const value = validateVariableValue(body.value ?? ''); if (!value.ok) return badRequest(value.reason)
    const description = typeof body.description === 'string' ? body.description.trim().slice(0, VARIABLE_MAX_DESCRIPTION_LENGTH) : ''
    try {
      const result = await upsertOrgVariable(ctx.orgId, ctx.userId || null, { key: key.key, value: value.value, description })
      if (!result.ok) return badRequest(result.reason)
      return ok({ key: key.key })
    } catch { return serverError('Failed to save the variable') }
  },
})

export const { GET, PUT } = handlers
