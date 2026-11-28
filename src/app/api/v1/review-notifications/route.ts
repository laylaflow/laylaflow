import { z } from 'zod'
import { createHandlers, ok, badRequest, serverError, requireOrgRole } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { validateInput } from '@/lib/validations'
import { readBoundedRequestJson } from '@/services/http-utils'

/**
 * A reviewer's own switch for the "items are waiting for your review" email digest. Per person and
 * per organization, default on. Only owners and admins review, so only they have the switch.
 */
const PutSchema = z.object({ emailEnabled: z.boolean() }).strict()
const emailConfigured = () => Boolean(process.env.RESEND_API_KEY && process.env.NOTIFICATION_FROM_EMAIL && process.env.NEXT_PUBLIC_APP_URL)

export const { GET, PUT } = createHandlers({
  async GET(_req, ctx) {
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied
    const { data, error } = await supabaseAdmin.from(TABLES.review_notification_state).select('email_enabled').eq('org_id', ctx.orgId).eq('user_id', ctx.userId).maybeSingle()
    if (error) return serverError('Failed to load notification settings')
    return ok({ emailEnabled: data ? data.email_enabled !== false : true, emailConfigured: emailConfigured() })
  },

  async PUT(req, ctx) {
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied
    let body: unknown
    try { body = await readBoundedRequestJson(req, 1024) } catch { return badRequest('Invalid JSON body') }
    const parsed = validateInput(PutSchema, body)
    if ('error' in parsed) return badRequest(parsed.error)
    // Only the switch is written, so the time of the last email is kept.
    const { error } = await supabaseAdmin.from(TABLES.review_notification_state)
      .upsert({ org_id: ctx.orgId, user_id: ctx.userId, email_enabled: parsed.data.emailEnabled }, { onConflict: 'org_id,user_id' })
    if (error) return serverError('Failed to save notification settings')
    return ok({ emailEnabled: parsed.data.emailEnabled, emailConfigured: emailConfigured() })
  },
})
