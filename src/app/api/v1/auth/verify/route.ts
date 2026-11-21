import { NextRequest, NextResponse } from 'next/server'
import { verifyMagicLinkSession } from '@/services/sso-service'
import { checkRateLimit } from '@/services/rate-limiter'
import { rateLimited, serviceUnavailable } from '@/lib/api-handler'
import { rateLimitSubject, UNRESOLVED_CLIENT_CEILING_PER_MIN } from '@/lib/rate-limit-subject'
import logger from '@/lib/logger'

/**
 * GET /api/v1/auth/verify
 *
 * Verifies the session after a magic link or OAuth redirect. The frontend
 * sends the session's access token in the Authorization header; the Supabase
 * Auth server validates the JWT and returns the user.
 *
 * The previous implementation called supabase.auth.getSession() on the
 * server, which can never succeed: the server-side client is created with
 * persistSession:false, so it has no session store to read from.
 *
 * Rate-limited per caller IP like the sibling auth routes (magic-link), and
 * fail closed — the limiter protects an unauthenticated endpoint.
 */

const VERIFY_LIMIT = 30
const VERIFY_WINDOW_MS = 60_000

export async function GET(req: NextRequest) {
  try {
    // Unresolved client address: bucket per session token (hashed) instead of one shared bucket.
    const bearer = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '').trim()
    const subject = rateLimitSubject(req.headers, bearer)
    let rate = await checkRateLimit(`auth-verify:${subject.key}`, VERIFY_LIMIT, VERIFY_WINDOW_MS)
    if (rate.allowed && subject.unresolved) {
      rate = await checkRateLimit('auth-verify:unresolved-ceiling', UNRESOLVED_CLIENT_CEILING_PER_MIN, VERIFY_WINDOW_MS)
    }
    if (!rate.allowed) {
      return rateLimited(Math.ceil((rate.resetAt - Date.now()) / 1000))
    }
  } catch (err) {
    logger.error({ err }, 'Auth verify rate limiter unavailable')
    return serviceUnavailable('Authentication service temporarily unavailable')
  }

  const authHeader = req.headers.get('authorization') || ''
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : ''
  const result = await verifyMagicLinkSession(token)

  if (!result.success) {
    return NextResponse.json(
      { success: false, error: result.error ?? 'No active session' },
      { status: 401 },
    )
  }

  return NextResponse.json({
    success: true,
    userId: result.userId,
    email: result.email,
  })
}
