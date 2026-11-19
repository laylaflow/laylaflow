import { NextRequest, NextResponse } from 'next/server'
import { getClientIp as resolveClientIp } from '@/lib/client-ip'
import logger from '@/lib/logger'
import { signInWithEmail, signUp } from '@/lib/supabase-service'
import { supabase, supabaseAdmin } from '@/lib/db'
import { ok, badRequest, forbidden, serviceUnavailable } from '@/lib/api-handler'
import { LoginSchema, RegisterSchema, ChangePasswordSchema } from '@/lib/validations'
import { checkAuthRateLimit } from '@/services/rate-limiter'
import { tokenCameFromOneTimeLink } from '@/lib/auth-links'

// AUDIT-FOLLOWUP fix: this endpoint is unauthenticated by nature (it's how
// a user gets a session in the first place), which meant it was the one
// route in the app with no rate limiting at all — every other route gets
// per-user limiting automatically from createHandlers(). Without this, an
// attacker could attempt unlimited login/password combinations
// (credential stuffing) against it.
function getClientIp(req: NextRequest): string {
  return resolveClientIp(req.headers)
}

const REFRESH_COOKIE = 'fp_refresh_token'



function setRefreshCookie(response: NextResponse, refreshToken: string) {
  response.cookies.set({
    name: REFRESH_COOKIE,
    value: refreshToken,
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    maxAge: 60 * 60 * 24 * 30,
  })
}

function clearRefreshCookie(response: NextResponse) {
  response.cookies.set({
    name: REFRESH_COOKIE,
    value: '',
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    maxAge: 0,
  })
}

function sessionPayload(session: { access_token?: string | null; expires_at?: number | null; expires_in?: number | null; token_type?: string | null } | null) {
  if (!session?.access_token) return null
  return {
    access_token: session.access_token,
    expires_at: session.expires_at ?? null,
    expires_in: session.expires_in ?? null,
    token_type: session.token_type ?? 'bearer',
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json() as Record<string, unknown>
    const action = String(body.action || 'login')

    // Refresh/logout use a server-held HttpOnly token and should not consume
    // the credential-stuffing budget. Login, registration and password reset
    // remain IP-rate-limited.
    if (action === 'login' || action === 'register' || action === 'forgot-password' || action === 'exchange-session' || action === 'reset-password' || action === 'resend-verification') {
      const ip = getClientIp(req)
      let rateLimit
      try {
        rateLimit = await checkAuthRateLimit(ip)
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
      if (refreshToken) {
        try {
          // Exchange the server-held refresh token only long enough to identify
          // the session owner, then revoke the current authenticated session. The
          // browser cookie is cleared regardless of revocation outcome.
          const { data } = await supabase.auth.refreshSession({ refresh_token: refreshToken })
          if (data.session?.access_token) {
            const { error: revokeError } = await supabaseAdmin.auth.admin.signOut(data.session.access_token, 'local')
            if (revokeError) logger.error({ err: revokeError }, 'Failed to revoke authenticated sessions during logout')
          }
        } catch (err) {
          logger.warn({ err }, 'Logout session revocation failed; clearing local session')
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
      const { data, error } = await supabase.auth.refreshSession({ refresh_token: refreshToken })
      if (error || !data.session?.access_token || !data.session.refresh_token) {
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
    // Trade the refresh token for a fresh session so the browser gets FlowPilot's own HttpOnly cookie. The
    // refresh token is validated by Supabase itself, and the access token in the link is never trusted.
    if (action === 'exchange-session') {
      const refreshToken = typeof body.refreshToken === 'string' ? body.refreshToken.trim() : ''
      if (!refreshToken || refreshToken.length > 2048) return badRequest('This sign-in link is not valid')
      const { data, error } = await supabase.auth.refreshSession({ refresh_token: refreshToken })
      if (error || !data.session?.access_token || !data.session.refresh_token) return forbidden('This sign-in link has expired. Please sign in again.')
      const response = ok({ session: sessionPayload(data.session), user: data.user }) as NextResponse
      response.headers.set('Cache-Control', 'no-store, private')
      setRefreshCookie(response, data.session.refresh_token)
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
      const { data: userData, error: userError } = await supabase.auth.getUser(accessToken)
      if (userError || !userData.user) return forbidden('This reset link has expired. Please request a new one.')
      const { error: updateError } = await supabaseAdmin.auth.admin.updateUserById(userData.user.id, { password: password.data })
      if (updateError) {
        logger.error({ err: updateError }, 'Password reset could not be saved')
        return badRequest('Password could not be updated. Please try again.')
      }
      const { error: signOutError } = await supabaseAdmin.auth.admin.signOut(accessToken, 'global')
      if (signOutError) logger.warn({ err: signOutError }, 'Could not sign out other sessions after a password reset')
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
