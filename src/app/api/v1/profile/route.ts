import { createHandlers, ok, badRequest } from '@/lib/api-handler'
import { updateUserProfile } from '@/lib/supabase-service'
import { validateInput, UpdateProfileSchema } from '@/lib/validations'
import { requestLogger } from '@/lib/logger'
import { supabaseAdmin } from '@/lib/db'

/**
 * GET /api/v1/profile  — fetch current user's profile
 * PUT /api/v1/profile  — update display name or avatar
 */
const handlers = createHandlers({
  async GET(req, ctx, _params) {
    const log = requestLogger(req, ctx)
    const { getUserProfile } = await import('@/lib/supabase-service')
    const profile = await getUserProfile(ctx.userId)
    // Whether the sign-in email has been confirmed. Unknown (null) when the auth service cannot say.
    let emailVerified: boolean | null = null
    try {
      const { data } = await supabaseAdmin.auth.admin.getUserById(ctx.userId)
      if (data?.user) emailVerified = Boolean(data.user.email_confirmed_at)
    } catch (err) {
      log.warn({ err }, 'Could not read email verification state')
    }
    log.info({ userId: ctx.userId }, 'Fetched user profile')
    return ok({ ...(profile ?? {}), email_verified: emailVerified })
  },

  async PUT(req, ctx, _params) {
    const log = requestLogger(req, ctx)

    let body: Record<string, unknown>
    try {
      body = await req.json()
    } catch {
      return badRequest('Invalid JSON body')
    }

    const result = validateInput(UpdateProfileSchema, body)
    if ('error' in result) {
      log.warn({ userId: ctx.userId, issues: result.issues }, 'Profile update validation failed')
      return badRequest(result.error)
    }

    const updates: Record<string, unknown> = {}
    if (result.data.displayName !== undefined) updates.display_name = result.data.displayName
    if (result.data.avatarUrl !== undefined) updates.avatar_url = result.data.avatarUrl

    if (Object.keys(updates).length === 0) {
      return badRequest('No fields to update')
    }

    const updated = await updateUserProfile(ctx.userId, updates)
    log.info({ userId: ctx.userId, fields: Object.keys(updates) }, 'Profile updated')
    return ok(updated)
  },
})

export const { GET, PUT } = handlers
