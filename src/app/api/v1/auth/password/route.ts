import { createHandlers, ok, badRequest, forbidden, serverError } from '@/lib/api-handler'
import { getUserProfile } from '@/lib/supabase-service'
import { supabase, supabaseAdmin } from '@/lib/db'
import { validateInput, ChangePasswordSchema } from '@/lib/validations'
import logger from '@/lib/logger'

const handlers = createHandlers({
  async PUT(req, ctx, _params) {
    let body: unknown
    try {
      body = await req.json()
    } catch {
      return badRequest('Invalid JSON body')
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
        if (signOutError) logger.warn({ err: signOutError, userId: ctx.userId }, 'Could not sign out other sessions after a password change')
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
