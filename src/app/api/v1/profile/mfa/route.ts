import { NextResponse } from 'next/server'
import { createHandlers, ok, badRequest, serverError, rateLimited, serviceUnavailable } from '@/lib/api-handler'
import { requestLogger } from '@/lib/logger'
import { checkRateLimit } from '@/services/rate-limiter'
import { setRefreshCookie, sessionPayload } from '@/lib/auth-session'
import {
  clearRecoveryCodes, enrollTotp, invalidateMfaCache, recoveryCodesRemaining, removeAllFactors,
  removeUnverifiedFactors, replaceRecoveryCodes, verifiedFactorIds, verifyTotp,
} from '@/lib/mfa'

/**
 * Two-factor sign-in settings for the signed-in person.
 *
 *   GET                                  -> { enabled, recoveryCodesRemaining }
 *   POST { action: 'enroll' }            -> start setup: { factorId, secret, qrCode }
 *   POST { action: 'confirm', factorId, code }
 *                                        -> finish setup: { recoveryCodes } and an upgraded session
 *   POST { action: 'new-recovery-codes', code }  -> a fresh set of codes
 *   POST { action: 'disable', code }     -> turn two-factor off
 *
 * Changing anything that already protects the account needs a current code, so a session left open on a
 * shared computer cannot quietly switch two-factor off.
 */

const bearer = (req: Request) => (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '')
const sixDigits = (value: unknown) => (typeof value === 'string' ? value.replace(/\s/g, '') : '')

const handlers = createHandlers({
  async GET(req, ctx) {
    const log = requestLogger(req, ctx)
    try {
      const enabled = (await verifiedFactorIds(ctx.userId)).length > 0
      return ok({ enabled, recoveryCodesRemaining: enabled ? await recoveryCodesRemaining(ctx.userId) : 0 })
    } catch (error) {
      log.error({ error }, 'Two-factor status failed')
      return serverError('Could not read your two-factor settings.')
    }
  },

  async POST(req, ctx) {
    const log = requestLogger(req, ctx)
    let body: Record<string, unknown>
    try { body = await req.json() } catch { return badRequest('Invalid JSON body') }
    const token = bearer(req)

    // Confirm/disable/new-recovery-codes check 6-digit codes, so they get the same budget as the
    // sign-in step (`rl:mfa:<user>` in /api/auth). Fail closed if the limiter is down.
    try {
      const limit = await checkRateLimit(`rl:mfa:${ctx.userId}`, 6, 60_000)
      if (!limit.allowed) return rateLimited(Math.ceil((limit.resetAt - Date.now()) / 1000))
    } catch (error) {
      log.error({ error }, 'Two-factor rate limiter unavailable')
      return serviceUnavailable('Two-factor service temporarily unavailable')
    }

    try {
      // Fresh read: this decision gates enabling/disabling, so it must not rely on another replica's cache.
      const factors = await verifiedFactorIds(ctx.userId, { fresh: true })
      const enabled = factors.length > 0

      if (body.action === 'enroll') {
        if (enabled) return badRequest('Two-factor sign-in is already on.')
        await removeUnverifiedFactors(ctx.userId)
        const started = await enrollTotp(token, 'Authenticator app')
        if ('error' in started) return badRequest(started.error)
        return ok({ factorId: started.id, secret: started.secret, qrCode: started.qrCode })
      }

      if (body.action === 'confirm') {
        if (enabled) return badRequest('Two-factor sign-in is already on.')
        const code = sixDigits(body.code)
        const factorId = typeof body.factorId === 'string' ? body.factorId : ''
        if (!factorId || !/^\d{6}$/.test(code)) return badRequest('Enter the 6-digit code from your authenticator app')
        const result = await verifyTotp(token, factorId, code)
        if (!result.ok) return badRequest('That code is not right. Check the app and try again.')
        invalidateMfaCache(ctx.userId)
        const recoveryCodes = await replaceRecoveryCodes(ctx.userId)
        // Supabase answers with a session promoted to the second level; the browser must switch to it.
        const response = ok({ recoveryCodes, session: sessionPayload(result.session) }) as NextResponse
        response.headers.set('Cache-Control', 'no-store, private')
        setRefreshCookie(response, result.session.refresh_token)
        return response
      }

      if (body.action === 'disable' || body.action === 'new-recovery-codes') {
        if (!enabled) return badRequest('Two-factor sign-in is not on.')
        const code = sixDigits(body.code)
        if (!/^\d{6}$/.test(code)) return badRequest('Enter the 6-digit code from your authenticator app')
        const proof = await verifyTotp(token, factors[0], code)
        if (!proof.ok) return badRequest('That code is not right. Check the app and try again.')
        if (body.action === 'disable') {
          await removeAllFactors(ctx.userId)
          await clearRecoveryCodes(ctx.userId)
          log.info({ userId: ctx.userId }, 'Two-factor sign-in turned off')
          return ok({ enabled: false })
        }
        return ok({ recoveryCodes: await replaceRecoveryCodes(ctx.userId) })
      }

      return badRequest('Unknown action')
    } catch (error) {
      log.error({ error }, 'Two-factor change failed')
      return serverError('Could not update two-factor sign-in. Please try again.')
    }
  },
})

export const { GET, POST } = handlers
