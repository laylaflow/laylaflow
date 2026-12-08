import { badRequest, createHandlers, ok, requireOrgRole, serverError } from '@/lib/api-handler'
import { parseFormSettings } from '@/services/virtual-office/office-form-rules'
import { readFormConfig, saveFormConfig } from '@/services/virtual-office/office-intake-form'

// GET /api/v1/virtual-office/intake-form: this office's public form link settings, or null before it was ever set up.
// PUT saves them. The first save creates the link; replaceLink: true gives it a new code so the old link stops working.
// Owners and admins only.
export const { GET, PUT } = createHandlers({
  async GET(_req, ctx) {
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied
    try {
      return ok({ form: await readFormConfig(ctx.orgId) })
    } catch {
      return serverError('The form settings could not be loaded')
    }
  },

  async PUT(req, ctx) {
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied
    let body: Record<string, unknown>
    try {
      body = (await req.json()) as Record<string, unknown>
    } catch {
      return badRequest('Invalid JSON body')
    }
    const parsed = parseFormSettings(body)
    if (!parsed.ok) return badRequest(parsed.message)
    try {
      return ok({ form: await saveFormConfig(ctx.orgId, ctx.userId, parsed.settings, body.replaceLink === true) })
    } catch {
      return serverError('The form settings could not be saved')
    }
  },
})
