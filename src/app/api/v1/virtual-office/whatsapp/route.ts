import { badRequest, createHandlers, ok, requireOrgRole, serverError } from '@/lib/api-handler'
import { parseWhatsappSettings } from '@/services/virtual-office/office-whatsapp-rules'
import { readWhatsappChannel, saveWhatsappChannel, WhatsappChannelError } from '@/services/virtual-office/office-whatsapp'

// GET /api/v1/virtual-office/whatsapp: this office's WhatsApp channel, or null before it was set up. The Meta app secret
// is never returned, only whether one is saved. PUT saves the settings; replaceAddress: true issues a new private
// address and verify token, so the old ones stop working. Owners and admins only.
export const { GET, PUT } = createHandlers({
  async GET(_req, ctx) {
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied
    try {
      return ok({ channel: await readWhatsappChannel(ctx.orgId) })
    } catch {
      return serverError('The WhatsApp settings could not be loaded')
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
    const parsed = parseWhatsappSettings(body)
    if (!parsed.ok) return badRequest(parsed.message)
    try {
      return ok({ channel: await saveWhatsappChannel(ctx.orgId, ctx.userId, parsed.settings, body.replaceAddress === true) })
    } catch (error) {
      if (error instanceof WhatsappChannelError) return badRequest(error.message)
      return serverError('The WhatsApp settings could not be saved')
    }
  },
})
