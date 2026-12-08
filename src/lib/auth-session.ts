import type { NextResponse } from 'next/server'

export const REFRESH_COOKIE = 'fp_refresh_token'

export function setRefreshCookie(response: NextResponse, refreshToken: string) {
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

export function clearRefreshCookie(response: NextResponse) {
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

export function sessionPayload(session: { access_token?: string | null; expires_at?: number | null; expires_in?: number | null; token_type?: string | null } | null) {
  if (!session?.access_token) return null
  return {
    access_token: session.access_token,
    expires_at: session.expires_at ?? null,
    expires_in: session.expires_in ?? null,
    token_type: session.token_type ?? 'bearer',
  }
}


/** True only for provider responses that establish the presented session token is no longer valid. */
export function isDefinitivelyInvalidAuthSessionError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const status = (error as { status?: unknown }).status
  return status === 400 || status === 401 || status === 403
}
