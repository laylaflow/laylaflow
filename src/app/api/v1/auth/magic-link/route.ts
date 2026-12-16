import { NextRequest, NextResponse } from 'next/server'
import { sendMagicLink } from '@/services/sso-service'
import { validateInput } from '@/lib/validations'
import { z } from 'zod'
import { checkRateLimit } from '@/services/rate-limiter'
import { rateLimited, serviceUnavailable } from '@/lib/api-handler'
import { getClientIp } from '@/lib/client-ip'
import logger from '@/lib/logger'
import { readBoundedRequestJson } from '@/services/http-utils'

/**
 * POST /api/v1/auth/magic-link
 *
 * Sends a passwordless magic link to the user's email. The user clicks
 * the link in their email and is authenticated via Supabase's built-in
 * OTP flow.
 *
 * Strictly additive: a new route. No existing route is modified.
 *
 * Body:
 *   { email: "user@example.com" }
 *
 * Rate-limited: 5 magic-link requests per minute per IP to prevent abuse.
 */

const MagicLinkSchema = z.object({
  email: z.string().email('Please enter a valid email address').max(200),
})

const MAGIC_LINK_LIMIT = 5
const MAGIC_LINK_WINDOW_MS = 60_000

export async function POST(req: NextRequest) {
  // Rate limit per caller IP, resolved hop-count-aware from the forwarding
  // headers. The leftmost X-Forwarded-For entry is client-controlled, so
  // trusting it let a single attacker rotate fake headers to bypass the
  // email-bombing budget. Fail closed (same pattern as /api/auth): the limit
  // exists to stop mail abuse, so an unavailable limiter must not open the
  // gates.
  const ip = getClientIp(req.headers)
  let rate
  try {
    rate = await checkRateLimit(`magic-link:${ip}`, MAGIC_LINK_LIMIT, MAGIC_LINK_WINDOW_MS)
  } catch (err) {
    logger.error({ err, ip }, 'Magic-link rate limiter unavailable')
    return serviceUnavailable('Authentication service temporarily unavailable')
  }
  if (!rate.allowed) {
    return rateLimited(Math.ceil((rate.resetAt - Date.now()) / 1000))
  }

  let body: unknown
  try { body = await readBoundedRequestJson(req, 4 * 1024) } catch {
    return NextResponse.json({ success: false, error: 'Invalid JSON body' }, { status: 400 })
  }

  const parsed = validateInput(MagicLinkSchema, body)
  if ('error' in parsed) {
    return NextResponse.json({ success: false, error: parsed.error }, { status: 400 })
  }

  const result = await sendMagicLink(parsed.data.email)

  // The auth provider's own message can reveal whether an address is registered, so it goes to the log and the
  // caller always gets the same answer (anti-enumeration).
  if (!result.success) logger.warn({ error: result.error }, 'Magic link could not be sent')

  return NextResponse.json({
    success: true,
    message: 'If an account with that email exists, a magic link has been sent.',
  })
}
