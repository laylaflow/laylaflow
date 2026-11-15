import { NextRequest, NextResponse } from 'next/server'
import { sendMagicLink } from '@/services/sso-service'
import { validateInput } from '@/lib/validations'
import { z } from 'zod'
import { checkRateLimit } from '@/services/rate-limiter'
import { rateLimited } from '@/lib/api-handler'
import logger from '@/lib/logger'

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
  // Rate limit.
  try {
    const ip = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown'
    const rate = await checkRateLimit(`magic-link:${ip}`, MAGIC_LINK_LIMIT, MAGIC_LINK_WINDOW_MS)
    if (!rate.allowed) {
      return rateLimited(Math.ceil((rate.resetAt - Date.now()) / 1000))
    }
  } catch {
    // Rate limiter unavailable — allow the request but log.
    logger.warn('Magic-link rate limiter unavailable')
  }

  let body: unknown
  try { body = await req.json() } catch {
    return NextResponse.json({ success: false, error: 'Invalid JSON body' }, { status: 400 })
  }

  const parsed = validateInput(MagicLinkSchema, body)
  if ('error' in parsed) {
    return NextResponse.json({ success: false, error: parsed.error }, { status: 400 })
  }

  const result = await sendMagicLink(parsed.data.email)

  if (!result.success) {
    return NextResponse.json({ success: false, error: result.error }, { status: 400 })
  }

  // Always return success — even if the email doesn't exist, we don't
  // leak which emails are registered (anti-enumeration).
  return NextResponse.json({
    success: true,
    message: 'If an account with that email exists, a magic link has been sent.',
  })
}
