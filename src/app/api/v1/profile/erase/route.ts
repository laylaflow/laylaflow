import { createHandlers, ok, badRequest, serverError } from '@/lib/api-handler'
import { NextResponse } from 'next/server'
import { assessErasure, deleteAuthAccount, deleteOrganizations, eraseUserData } from '@/services/gdpr-service'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { requestLogger } from '@/lib/logger'
import { hashEmailForLog } from '@/lib/email-log-hash'
import { clearRefreshCookie } from '@/lib/auth-session'

/**
 * POST /api/v1/profile/erase
 *
 * GDPR right to erasure (Article 17). Deletes all of the authenticated
 * user's personal data. Irreversible.
 *
 * Strictly additive: a new route. No existing route is modified.
 *
 * Body:
 *   { confirm: "DELETE" }
 *
 * The `confirm` field is a safety check — the user must type "DELETE"
 * to confirm. The endpoint also logs the erasure in the
 * `gdpr_erasure_log` table for compliance audit purposes.
 *
 * After erasure, the user's session is invalid (their profile is
 * anonymized and their org memberships are deleted). The frontend
 * should redirect to the login page.
 */

const handlers = createHandlers({
  /** What deleting would involve: whether it is blocked, and which organisations the person is the only member of. */
  async GET(req, ctx) {
    const log = requestLogger(req, ctx)
    try {
      return ok(await assessErasure(ctx.userId))
    } catch (error) {
      log.error({ error }, 'Account deletion check failed')
      return serverError('Could not check your account. Please try again.')
    }
  },

  async POST(req, ctx) {
    const log = requestLogger(req, ctx)

    let body: Record<string, unknown>
    try { body = await req.json() } catch { return badRequest('Invalid JSON body') }

    const confirm = typeof body.confirm === 'string' ? body.confirm : ''
    if (confirm !== 'DELETE') {
      return badRequest('Confirmation required: send { "confirm": "DELETE" } to erase your data.')
    }

    const deleteOrganization = body.deleteOrganization === true

    let assessment
    try {
      assessment = await assessErasure(ctx.userId)
    } catch (error) {
      log.error({ error }, 'Account deletion check failed')
      return serverError('Could not check your account. Please try again.')
    }
    if (!assessment.ok) {
      return NextResponse.json({ success: false, error: assessment.reason, message: assessment.reason }, { status: 409 })
    }

    try {
      // Fetch the email before erasure (for the audit log).
      const { data: profile } = await supabaseAdmin
        .from(TABLES.profiles)
        .select('email')
        .eq('id', ctx.userId)
        .maybeSingle()
      const userEmail = profile?.email ?? ''

      const result = await eraseUserData(ctx.userId)

      // Log the erasure. AUDIT fix: a failed compliance-log write used to be
      // swallowed entirely; now it is mirrored into the general audit log so
      // the erasure trail is never lost. The erasure itself still succeeds —
      // failing the request now would leave the user half-erased.
      try {
        await supabaseAdmin.from('gdpr_erasure_log').insert({
          user_id: ctx.userId,
          user_email: hashEmailForLog(userEmail), // hash only: the log must not retain the erased address
          deleted_tables: result.deleted,
          anonymized: result.anonymized,
        })
      } catch (erasureLogError) {
        log.error({ error: erasureLogError, userId: ctx.userId }, 'Failed to write the gdpr_erasure_log row — mirroring to audit_logs')
        try {
          await supabaseAdmin.from('audit_logs').insert({
            user_id: ctx.userId,
            action: 'gdpr_erasure_log_write_failed',
            resource_type: 'gdpr_erasure_log',
            resource_id: ctx.userId,
            metadata: { user_email: hashEmailForLog(userEmail), deleted_tables: result.deleted, anonymized: result.anonymized },
          })
        } catch (auditFallbackError) {
          log.error({ error: auditFallbackError, userId: ctx.userId, deleted: result.deleted }, 'GDPR erasure completed but neither compliance log could be written')
        }
      }

      // The organisations the person was the only member of, if they chose to delete them.
      if (deleteOrganization && assessment.soleOrgs.length > 0) {
        result.deleted.organizations = await deleteOrganizations(assessment.soleOrgs.map(o => o.id))
      }
      // Last: the sign-in account, which still holds the email address.
      await deleteAuthAccount(ctx.userId)

      log.info({ userId: ctx.userId, deleted: result.deleted }, 'GDPR data erasure completed')

      const response = ok({
        message: 'Your account and personal data have been deleted.',
        deleted: result.deleted,
        anonymized: result.anonymized,
      }) as NextResponse
      // The sign-in account is gone; do not leave its refresh token in the browser.
      clearRefreshCookie(response)
      return response
    } catch (error) {
      log.error({ error }, 'GDPR data erasure failed')
      return serverError('Could not erase your data. Please contact support.')
    }
  },
})

export const { GET, POST } = handlers
