import { createHandlers, ok, serverError } from '@/lib/api-handler'
import { officeEmailAddressesFor } from '@/services/virtual-office/office-email'

// GET /api/v1/virtual-office/email-address — the addresses that send email into this office's intake.
export const { GET } = createHandlers({
  async GET(_req, ctx) {
    const domain = process.env.EMAIL_INBOUND_DOMAIN
    const secret = process.env.EMAIL_INBOUND_SECRET
    if (!domain || !secret || !process.env.RESEND_INBOUND_WEBHOOK_SECRET || !process.env.RESEND_API_KEY) return ok({ configured: false, addresses: [] })
    try {
      return ok({ configured: true, addresses: await officeEmailAddressesFor(ctx.orgId, domain, secret) })
    } catch {
      return serverError('Could not load the email addresses')
    }
  },
})
