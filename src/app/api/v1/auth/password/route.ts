import { createHandlers, ok, badRequest, forbidden, serverError, serviceUnavailable } from '@/lib/api-handler'
import { getUserProfile } from '@/lib/supabase-service'
import { supabase, supabaseAdmin } from '@/lib/db'
import { validateInput, ChangePasswordSchema } from '@/lib/validations'
import logger from '@/lib/logger'
import { readBoundedRequestJson } from '@/services/http-utils'

const handlers = createHandlers({
  async PUT(req, ctx, _params) {
    let body: unknown
    try {
      body = await readBoundedRequestJson<Record<string, unknown>>(req, 32 * 1024)
    } catch {
      return badRequest('Invalid or oversized JSON body')
    }

    const parsed = validateInput(ChangePasswordSchema, body)
    if ('error' in parsed) return badRequest(parsed.error)

    const { currentPassword, newPassword } = parsed.data
    if (currentPassword === newPassword) return badRequest('New password must differ from current password')
    if (newPassword.length < 8) return badRequest('Password must be at least 8 characters')

    try {
      const profile = await getUserProfile(ctx.userId)
      const { error: verifyError } = await supabase.auth.signInWithPassword({
        email: profile.email,
        password: currentPassword,
      })

      if (verifyError) return forbidden('Current password is incorrect')

      const { error: updateError } = await supabaseAdmin.auth.admin.updateUserById(ctx.userId, {
        password: newPassword,
      })
      if (updateError) {
        logger.error({ err: updateError, userId: ctx.userId }, 'Password update failed')
        return serverError('Failed to update password')
      }

      // A changed password should end every other session (a thief's included). 'others' keeps this one.
      const token = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '').trim()
      if (token) {
        const { error: signOutError } = await supabaseAdmin.auth.admin.signOut(token, 'others')
        if (signOutError) {
          logger.error({ err: signOutError, userId: ctx.userId }, 'Password changed but other-session revocation failed')
          return serviceUnavailable('Your password was changed, but we could not revoke other sessions. Please sign out and contact support.')
        }
      }

      logger.info({ userId: ctx.userId }, 'Password updated')
      return ok({ updated: true })
    } catch (err) {
      logger.error({ err, userId: ctx.userId }, 'Password change request failed')
      return serverError('Failed to update password')
    }
  },
})

export const { PUT } = handlers
