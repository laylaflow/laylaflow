import { z } from 'zod'
import { createHandlers, ok, badRequest, serverError, requireOrgRole } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { validateInput } from '@/lib/validations'
import { readBoundedRequestJson } from '@/services/http-utils'

/**
 * A person's own switch for LayPilot's daily brief email. Per person and per organization, off by default.
 * Viewers cannot use LayPilot, so they have no switch.
 */
const PutSchema = z.object({ emailEnabled: z.boolean() }).strict()
const emailConfigured = () => Boolean(process.env.RESEND_API_KEY && process.env.NOTIFICATION_FROM_EMAIL && process.env.NEXT_PUBLIC_APP_URL)

export const { GET, PUT } = createHandlers({
  async GET(_req, ctx) {
    const denied = requireOrgRole(ctx, ['owner', 'admin', 'member'])
    if (denied) return denied
    const { data, error } = await supabaseAdmin.from(TABLES.laypilot_brief_email).select('email_enabled').eq('org_id', ctx.orgId).eq('user_id', ctx.userId).maybeSingle()
    if (error) return serverError('Failed to load brief email settings')
    return ok({ emailEnabled: data ? data.email_enabled === true : false, emailConfigured: emailConfigured() })
  },

  async PUT(req, ctx) {
    const denied = requireOrgRole(ctx, ['owner', 'admin', 'member'])
    if (denied) return denied
    let body: unknown
    try { body = await readBoundedRequestJson(req, 1024) } catch { return badRequest('Invalid JSON body') }
    const parsed = validateInput(PutSchema, body)
    if ('error' in parsed) return badRequest(parsed.error)
    // Only the switch is written, so the time of the last email is kept (turning it off and on cannot send twice a day).
    const { error } = await supabaseAdmin.from(TABLES.laypilot_brief_email)
      .upsert({ org_id: ctx.orgId, user_id: ctx.userId, email_enabled: parsed.data.emailEnabled }, { onConflict: 'org_id,user_id' })
    if (error) return serverError('Failed to save brief email settings')
    return ok({ emailEnabled: parsed.data.emailEnabled, emailConfigured: emailConfigured() })
  },
})
