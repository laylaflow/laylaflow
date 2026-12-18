import { createHandlers, ok, badRequest, forbidden, serverError, serviceUnavailable } from '@/lib/api-handler'
import { getUserProfile } from '@/lib/supabase-service'
import { createAuthClient, supabaseAdmin } from '@/lib/db'
import { validateInput, ChangePasswordSchema } from '@/lib/validations'
import logger from '@/lib/logger'
import { readBoundedRequestJson } from '@/services/http-utils'
import { passwordBreachMessage } from '@/services/leaked-password'
import { revokeOtherAuthSessions, markUserRevocationProviderConfirmed } from '@/services/auth-session-revocations'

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

    // Same leaked-password gate as sign-up and reset: only the first five characters of the
    // password's SHA-1 hash are sent to the breach corpus (k-anonymity); an unreachable corpus
    // lets the change proceed rather than locking the person out of their own settings page.
    const breach = await passwordBreachMessage(newPassword)
    if (breach) return badRequest(breach)

    try {
      const profile = await getUserProfile(ctx.userId)
      const { error: verifyError } = await createAuthClient().auth.signInWithPassword({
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

      // Block previously issued access JWTs, then revoke their refresh sessions.
      const token = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '').trim()
      if (!token) return serviceUnavailable('Could not identify the current session for secure password rotation.')

      let revocationPersisted = false
      try {
        await revokeOtherAuthSessions(ctx.userId, token)
        revocationPersisted = true
      } catch (revocationError) {
        logger.error({ err: revocationError, userId: ctx.userId }, 'Could not persist old-session access-token revocation')
      }

      const { error: signOutError } = await supabaseAdmin.auth.admin.signOut(token, 'others')
      if (signOutError) {
        logger.error({ err: signOutError, userId: ctx.userId }, 'Password changed but other-session provider revocation failed')
        return serviceUnavailable('Your password was changed, but other sessions could not be revoked. Please contact support.')
      }

      if (!revocationPersisted) {
        try {
          await revokeOtherAuthSessions(ctx.userId, token)
          revocationPersisted = true
        } catch (revocationError) {
          logger.error({ err: revocationError, userId: ctx.userId }, 'Could not persist old-session revocation after provider sign-out')
        }
      }
      if (!revocationPersisted) return serviceUnavailable('Your password changed, but old access sessions could not be invalidated.')

      try {
        await markUserRevocationProviderConfirmed(ctx.userId)
      } catch (confirmationError) {
        logger.error({ err: confirmationError, userId: ctx.userId }, 'Could not confirm provider revocation after password change')
        return serviceUnavailable('Your password changed, but session invalidation is still being confirmed.')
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
