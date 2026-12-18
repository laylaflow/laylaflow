import { NextRequest, NextResponse } from 'next/server'
import { getClientIp as resolveClientIp } from '@/lib/client-ip'
import { rateLimitSubject, UNRESOLVED_CLIENT_CEILING_PER_MIN } from '@/lib/rate-limit-subject'
import logger from '@/lib/logger'
import { signInWithEmail, signUp } from '@/lib/supabase-service'
import { createAuthClient, supabase, supabaseAdmin } from '@/lib/db'
import { ok, badRequest, forbidden, serviceUnavailable } from '@/lib/api-handler'
import { LoginSchema, RegisterSchema, ChangePasswordSchema } from '@/lib/validations'
import { checkAuthRateLimit } from '@/services/rate-limiter'
import { tokenCameFromOneTimeLink } from '@/lib/auth-links'
import { REFRESH_COOKIE, clearRefreshCookie, isDefinitivelyInvalidAuthSessionError, sessionPayload, setRefreshCookie } from '@/lib/auth-session'
import { readBoundedRequestJson } from '@/services/http-utils'
import { clearRecoveryCodes, consumeRecoveryCode, mustStepUp, removeAllFactors, verifiedFactorIds, verifyTotp } from '@/lib/mfa'
import { issueMfaTicket, openMfaTicket } from '@/services/mfa-ticket'
import { passwordBreachMessage } from '@/services/leaked-password'
import { checkRateLimit } from '@/services/rate-limiter'
import { revokeAuthSession, revokeAllAuthSessions, markUserRevocationProviderConfirmed, cancelUserSessionRevocation } from '@/services/auth-session-revocations'

// AUDIT-FOLLOWUP fix: this endpoint is unauthenticated by nature (it's how
// a user gets a session in the first place), which meant it was the one
// route in the app with no rate limiting at all — every other route gets
// per-user limiting automatically from createHandlers(). Without this, an
// attacker could attempt unlimited login/password combinations
// (credential stuffing) against it.
function getClientIp(req: NextRequest): string {
  return resolveClientIp(req.headers)
}


type FreshSession = { access_token: string; refresh_token: string; expires_at?: number | null; expires_in?: number | null; token_type?: string | null }

/**
 * If this person has two-factor turned on and the session only proves the password, hold the session
 * back and hand out an encrypted ticket instead. Returns null when no second step is needed.
 */
async function secondStepResponse(session: FreshSession, userId: string): Promise<NextResponse | null> {
  if (!(await mustStepUp(userId, session.access_token))) return null
  const [factorId] = await verifiedFactorIds(userId)
  const response = ok({ mfaRequired: true, ticket: issueMfaTicket({ userId, factorId, session }) }) as NextResponse
  response.headers.set('Cache-Control', 'no-store, private')
  return response
}

function signedIn(session: FreshSession, user: unknown): NextResponse {
  const response = ok({ user, session: sessionPayload(session) }) as NextResponse
  response.headers.set('Cache-Control', 'no-store, private')
  setRefreshCookie(response, session.refresh_token)
  return response
}

export async function POST(req: NextRequest) {
  try {
    let body: Record<string, unknown>
    try {
      body = await readBoundedRequestJson<Record<string, unknown>>(req, 32 * 1024)
    } catch {
      return badRequest('Invalid or oversized JSON body')
    }
    const action = String(body.action || 'login')

    // Refresh/logout use a server-held HttpOnly token and should not consume
    // the credential-stuffing budget. Login, registration and password reset
    // remain IP-rate-limited.
    if (action === 'login' || action === 'register' || action === 'forgot-password' || action === 'exchange-session' || action === 'reset-password' || action === 'resend-verification' || action === 'mfa-verify' || action === 'mfa-recover') {
      const ip = getClientIp(req)
      let rateLimit
      try {
        // With a resolvable client address this is exactly the per-IP limit. Without one, the
        // bucket is narrowed to the account (or MFA ticket) being attacked instead of one shared
        // 'unknown' bucket, and a ceiling across all such callers keeps rotation from bypassing it.
        const identifier = typeof body.ticket === 'string' && (action === 'mfa-verify' || action === 'mfa-recover')
          ? body.ticket
          : typeof body.email === 'string' ? body.email : null
        const subject = rateLimitSubject(req.headers, identifier)
        rateLimit = await checkAuthRateLimit(subject.key)
        if (rateLimit.allowed && subject.unresolved) {
          rateLimit = await checkRateLimit('rl:auth:unresolved-ceiling', UNRESOLVED_CLIENT_CEILING_PER_MIN, 60000)
        }
      } catch (err) {
        logger.error({ err }, 'Auth rate limiter unavailable')
        return serviceUnavailable('Authentication service temporarily unavailable')
      }
      if (!rateLimit.allowed) {
        logger.warn({ ip }, 'Auth endpoint rate limit exceeded')
        const retryAfterSec = Math.max(1, Math.ceil((rateLimit.resetAt - Date.now()) / 1000))
        return NextResponse.json(
          { success: false, message: 'Too many attempts. Please try again later.' },
          { status: 429, headers: { 'Retry-After': String(retryAfterSec), 'Cache-Control': 'no-store, private' } },
        )
      }
    }

    if (action === 'logout') {
      const refreshToken = req.cookies.get(REFRESH_COOKIE)?.value
      const authorization = req.headers.get('authorization') || ''
      const bearerToken = authorization.toLowerCase().startsWith('bearer ') ? authorization.slice(7).trim() : null
      let rotatedSession: FreshSession | null = null
      let tokenToRevoke: string | null = null

      if (refreshToken) {
        try {
          const { data, error } = await createAuthClient().auth.refreshSession({ refresh_token: refreshToken })
          if (error && !isDefinitivelyInvalidAuthSessionError(error)) {
            logger.error({ err: error }, 'Could not exchange the session token during logout')
            const response = serviceUnavailable('Could not confirm logout. Please retry.') as NextResponse
            response.headers.set('Cache-Control', 'no-store, private')
            setRefreshCookie(response, refreshToken)
            return response
          }
          rotatedSession = (data.session as FreshSession | null) ?? null
          tokenToRevoke = rotatedSession?.access_token ?? null
        } catch (err) {
          logger.error({ err }, 'Could not exchange the session token during logout')
          const response = serviceUnavailable('Could not confirm logout. Please retry.') as NextResponse
          response.headers.set('Cache-Control', 'no-store, private')
          setRefreshCookie(response, refreshToken)
          return response
        }
      }

      // If the HttpOnly refresh cookie is unavailable, revoke the authenticated
      // bearer session rather than only clearing the browser's local token.
      if (!tokenToRevoke && bearerToken) {
        const { data, error } = await supabase.auth.getUser(bearerToken)
        if (error && !isDefinitivelyInvalidAuthSessionError(error)) {
          logger.error({ err: error }, 'Could not validate the bearer session during logout')
          return serviceUnavailable('Could not confirm logout. Please retry.')
        }
        if (data.user) tokenToRevoke = bearerToken
      }

      if (tokenToRevoke) {
        try {
          await revokeAuthSession(tokenToRevoke)
        } catch (err) {
          logger.error({ err }, 'Could not persist server-side session revocation during logout')
          const response = serviceUnavailable('Could not confirm logout. Please retry.') as NextResponse
          response.headers.set('Cache-Control', 'no-store, private')
          if (rotatedSession?.refresh_token) setRefreshCookie(response, rotatedSession.refresh_token)
          else if (refreshToken) setRefreshCookie(response, refreshToken)
          return response
        }

        const { error: revokeError } = await supabaseAdmin.auth.admin.signOut(tokenToRevoke, 'local')
        if (revokeError && !isDefinitivelyInvalidAuthSessionError(revokeError)) {
          logger.error({ err: revokeError }, 'Identity-provider session revocation failed during logout')
          const response = serviceUnavailable('Could not confirm logout. Please retry.') as NextResponse
          response.headers.set('Cache-Control', 'no-store, private')
          if (rotatedSession?.refresh_token) setRefreshCookie(response, rotatedSession.refresh_token)
          else if (refreshToken) setRefreshCookie(response, refreshToken)
          return response
        }
      }

      const response = ok({ loggedOut: true }) as NextResponse
      response.headers.set('Cache-Control', 'no-store, private')
      clearRefreshCookie(response)
      return response
    }
    if (action === 'refresh') {
      const refreshToken = req.cookies.get(REFRESH_COOKIE)?.value
      if (!refreshToken) return forbidden('Session expired. Please log in again.')
      const { data, error } = await createAuthClient().auth.refreshSession({ refresh_token: refreshToken })
      if (error || !data.session?.access_token || !data.session.refresh_token) {
        const response = forbidden('Session expired. Please log in again.') as NextResponse
        response.headers.set('Cache-Control', 'no-store, private')
        clearRefreshCookie(response)
        return response
      }
      // A session that only proves the password (made before two-factor was turned on) is not enough any more.
      if (await mustStepUp(data.user?.id ?? '', data.session.access_token)) {
        const response = forbidden('Session expired. Please log in again.') as NextResponse
        response.headers.set('Cache-Control', 'no-store, private')
        clearRefreshCookie(response)
        return response
      }
      const response = ok({ session: sessionPayload(data.session), user: data.user }) as NextResponse
      response.headers.set('Cache-Control', 'no-store, private')
      setRefreshCookie(response, data.session.refresh_token)
      return response
    }

    // Back from a magic link or "Sign in with Google/GitHub": the browser holds Supabase tokens from the link.
    // Trade the refresh token for a fresh session so the browser gets LaylaFlow's own HttpOnly cookie. The
    // refresh token is validated by Supabase itself, and the access token in the link is never trusted.
    if (action === 'exchange-session') {
      const refreshToken = typeof body.refreshToken === 'string' ? body.refreshToken.trim() : ''
      if (!refreshToken || refreshToken.length > 2048) return badRequest('This sign-in link is not valid')
      const { data, error } = await createAuthClient().auth.refreshSession({ refresh_token: refreshToken })
      if (error || !data.session?.access_token || !data.session.refresh_token || !data.user) return forbidden('This sign-in link has expired. Please sign in again.')
      const held = await secondStepResponse(data.session as FreshSession, data.user.id)
      if (held) return held
      return signedIn(data.session as FreshSession, data.user)
    }

    // Second step of a two-factor sign-in: the ticket from the password step plus a code from the authenticator app.
    if (action === 'mfa-verify' || action === 'mfa-recover') {
      const ticket = await openMfaTicket(body.ticket)
      if (!ticket) return forbidden('This sign-in has expired. Please sign in again.')
      const limit = await checkRateLimit(`rl:mfa:${ticket.userId}`, 6, 60_000)
      if (!limit.allowed) return NextResponse.json({ success: false, message: 'Too many attempts. Please wait a minute and try again.' }, { status: 429, headers: { 'Retry-After': '60' } })

      if (action === 'mfa-verify') {
        const code = typeof body.code === 'string' ? body.code.replace(/\s/g, '') : ''
        if (!/^\d{6}$/.test(code)) return badRequest('Enter the 6-digit code from your authenticator app')
        const result = await verifyTotp(ticket.session.access_token, ticket.factorId, code)
        if (!result.ok) return forbidden(result.status >= 500 ? 'Could not check the code. Please try again.' : 'That code is not right. Check the app and try again.')
        const { data: userData } = await supabase.auth.getUser(result.session.access_token)
        return signedIn(result.session, userData.user ?? null)
      }

      // A recovery code works once, and turns two-factor off so the person can set it up again on a new device.
      const recovery = typeof body.recoveryCode === 'string' ? body.recoveryCode : ''
      if (!(await consumeRecoveryCode(ticket.userId, recovery))) return forbidden('That recovery code is not valid or was already used.')
      await removeAllFactors(ticket.userId)
      await clearRecoveryCodes(ticket.userId)
      logger.warn({ userId: ticket.userId }, 'Two-factor turned off with a recovery code')
      const { data: userData } = await supabase.auth.getUser(ticket.session.access_token)
      const response = signedIn(ticket.session, userData.user ?? null)
      return response
    }

    // Set a new password from a reset email. Only a token minted by the reset (one-time code) flow is
    // accepted: an ordinary password or OAuth session token cannot be used to change the password without
    // knowing the current one. Every other session of the account is signed out afterwards.
    if (action === 'reset-password') {
      const accessToken = typeof body.accessToken === 'string' ? body.accessToken.trim() : ''
      const password = ChangePasswordSchema.shape.newPassword.safeParse(body.newPassword)
      if (!accessToken) return badRequest('This reset link is not valid')
      if (!password.success) return badRequest(password.error.issues[0]?.message || 'Invalid password')
      if (!tokenCameFromOneTimeLink(accessToken)) return forbidden('This reset link is not valid. Please request a new one.')
      // The new password must not be one the breach corpus already knows. Only the first five
      // characters of its SHA-1 hash are sent (k-anonymity); an unreachable corpus lets it pass.
      const resetBreach = await passwordBreachMessage(password.data)
      if (resetBreach) return badRequest(resetBreach)
      const { data: userData, error: userError } = await supabase.auth.getUser(accessToken)
      if (userError || !userData.user) return forbidden('This reset link has expired. Please request a new one.')
      try {
        await revokeAllAuthSessions(userData.user.id)
      } catch (revocationError) {
        logger.error({ err: revocationError, userId: userData.user.id }, 'Could not block existing sessions before password reset')
        return serviceUnavailable('Authentication session revocation is temporarily unavailable. Please retry.')
      }

      const { error: updateError } = await supabaseAdmin.auth.admin.updateUserById(userData.user.id, { password: password.data })
      if (updateError) {
        try { await cancelUserSessionRevocation(userData.user.id) } catch (cancelError) {
          logger.error({ err: cancelError, userId: userData.user.id }, 'Could not roll back password-reset session revocation')
          return serviceUnavailable('Password was not changed, but session recovery needs support.')
        }
        logger.error({ err: updateError }, 'Password reset could not be saved')
        return badRequest('Password could not be updated. Please try again.')
      }
      const { error: signOutError } = await supabaseAdmin.auth.admin.signOut(accessToken, 'global')
      if (signOutError) {
        // The password has changed, but claiming success while old sessions may
        // remain active would hide a security failure. Fail visibly and require
        // the caller to contact support; never leave this browser's cookie set.
        logger.error({ err: signOutError, userId: userData.user.id }, 'Password changed but global session revocation failed')
        const response = serviceUnavailable('Your password was changed, but we could not revoke other sessions. Please contact support immediately.') as NextResponse
        response.headers.set('Cache-Control', 'no-store, private')
        clearRefreshCookie(response)
        return response
      }
      try {
        await markUserRevocationProviderConfirmed(userData.user.id)
      } catch (confirmationError) {
        logger.error({ err: confirmationError, userId: userData.user.id }, 'Provider-wide session revocation could not be confirmed')
        const response = serviceUnavailable('Your password changed, but session invalidation is still being confirmed. Please retry sign-in later.') as NextResponse
        response.headers.set('Cache-Control', 'no-store, private')
        clearRefreshCookie(response)
        return response
      }
      const response = ok({ reset: true }) as NextResponse
      response.headers.set('Cache-Control', 'no-store, private')
      clearRefreshCookie(response)
      return response
    }

    // Send the confirmation email again. The answer never says whether the address has an account.
    if (action === 'resend-verification') {
      const target = LoginSchema.shape.email.safeParse(body.email)
      if (!target.success) return badRequest('Valid email is required')
      try {
        const { error } = await supabase.auth.resend({
          type: 'signup',
          email: target.data,
          ...(process.env.NEXT_PUBLIC_APP_URL ? { options: { emailRedirectTo: `${process.env.NEXT_PUBLIC_APP_URL}/auth/callback` } } : {}),
        })
        if (error) logger.warn({ err: error }, 'Verification email could not be resent')
      } catch (err) {
        logger.error({ err }, 'Verification email resend failed')
      }
      return ok({ message: 'If that address needs confirming, a new email is on its way.' })
    }

    if (action === 'forgot-password') {
      const forgot = LoginSchema.shape.email.safeParse(body.email)
      if (!forgot.success) return badRequest('Valid email is required')
      try {
        const { error } = await supabase.auth.resetPasswordForEmail(forgot.data, {
          redirectTo: `${process.env.NEXT_PUBLIC_APP_URL || ''}/auth/reset`,
        })
        if (error) logger.error({ err: error }, 'resetPasswordForEmail error')
      } catch (err) {
        logger.error({ err }, 'Password reset request failed')
      }
      return ok({ message: 'If an account with that email exists, a reset link has been sent.' })
    }

    if (action === 'register') {
      const parsed = RegisterSchema.safeParse(body)
      if (!parsed.success) return badRequest(parsed.error.issues[0]?.message || 'Invalid registration data')
      // The same leaked-password gate as every other new-password path: a corpus hit is rejected
      // before any account exists; an unreachable corpus never blocks the registration itself.
      const registerBreach = await passwordBreachMessage(parsed.data.password)
      if (registerBreach) return badRequest(registerBreach)
      try {
        const data = await signUp(parsed.data.email, parsed.data.password, parsed.data.orgName)
        const response = ok({ user: data.user, session: sessionPayload(data.session) }) as NextResponse
        response.headers.set('Cache-Control', 'no-store, private')
        if (data.session?.refresh_token) setRefreshCookie(response, data.session.refresh_token)
        return response
      } catch (err) {
        logger.warn({ err }, 'Registration failed')
        return badRequest('Registration could not be completed')
      }
    }

    const parsed = LoginSchema.safeParse(body)
    if (!parsed.success) return badRequest(parsed.error.issues[0]?.message || 'Invalid login data')
    try {
      const data = await signInWithEmail(parsed.data.email, parsed.data.password)
      if (data.session?.access_token && data.session.refresh_token && data.user) {
        const held = await secondStepResponse(data.session as FreshSession, data.user.id)
        if (held) return held
      }
      const response = ok({ user: data.user, session: sessionPayload(data.session) }) as NextResponse
      response.headers.set('Cache-Control', 'no-store, private')
      if (data.session?.refresh_token) setRefreshCookie(response, data.session.refresh_token)
      return response
    } catch (err) {
      logger.warn({ err }, 'Login failed')
      return forbidden('Invalid email or password')
    }
  } catch {
    return badRequest('Invalid request body')
  }
}
