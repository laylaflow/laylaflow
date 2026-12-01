import { badRequest, createHandlers, ok, serverError } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { emailAddressFor } from '@/services/inbound-email'

// GET /api/v1/webhooks/email-address?path=new-lead — the address that sends email into this webhook's workflow.
export const { GET } = createHandlers({
  async GET(req, ctx) {
    const path = new URL(req.url).searchParams.get('path')?.trim().toLowerCase() ?? ''
    if (!path) return badRequest('path is required')
    const domain = process.env.EMAIL_INBOUND_DOMAIN
    const secret = process.env.EMAIL_INBOUND_SECRET
    const configured = Boolean(domain && secret && process.env.RESEND_INBOUND_WEBHOOK_SECRET && process.env.RESEND_API_KEY)
    if (!configured) return ok({ configured: false, address: null })
    try {
      const { data } = await supabaseAdmin
        .from(TABLES.webhooks)
        .select('id, path, signature_type, integration_id, is_active, projects!inner(org_id)')
        .eq('path', path)
        .eq('projects.org_id', ctx.orgId)
        .maybeSingle()
      const row = data as Record<string, unknown> | null
      if (!row || row.is_active !== true) return ok({ configured: true, address: null, reason: 'Create and activate this webhook under Webhooks first.' })
      if (String(row.signature_type || row.integration_id || 'hmac_sha256') !== 'hmac_sha256') return ok({ configured: true, address: null, reason: 'Email works with a standard signed webhook, not a provider-specific one.' })
      return ok({ configured: true, address: emailAddressFor({ id: String(row.id), path: String(row.path) }, domain!, secret!) })
    } catch {
      return serverError('Could not load the email address')
    }
  },
})
