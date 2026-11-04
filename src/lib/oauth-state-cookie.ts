import crypto from 'node:crypto'

/**
 * Binds an OAuth authorization attempt to the browser that started it.
 *
 * The `state` value alone only proves the callback belongs to SOME attempt. Because the
 * callback is unauthenticated, an attacker could start a flow in their own project and
 * trick a victim into approving it, which would store the victim's provider tokens in
 * the attacker's project. Setting `state` in an HttpOnly cookie when the flow starts and
 * requiring the callback to present the same value ties the approval to the original
 * browser. SameSite=Lax still sends the cookie on the provider's top-level redirect.
 */
export const OAUTH_STATE_COOKIE = 'fp_oauth_state'
export const OAUTH_STATE_COOKIE_PATH = '/api/v1/oauth'
export const OAUTH_STATE_TTL_SECONDS = 10 * 60

export function oauthStateCookieOptions(maxAge: number = OAUTH_STATE_TTL_SECONDS) {
  return {
    name: OAUTH_STATE_COOKIE,
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax' as const,
    path: OAUTH_STATE_COOKIE_PATH,
    maxAge,
  }
}

/** Constant-time check that the cookie value equals the callback's state parameter. */
export function oauthStateMatchesCookie(cookieValue: string | undefined | null, state: string | null): boolean {
  if (!cookieValue || !state) return false
  const a = Buffer.from(cookieValue)
  const b = Buffer.from(state)
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}
