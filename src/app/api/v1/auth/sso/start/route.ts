import { NextRequest, NextResponse } from 'next/server'
import { validateInput } from '@/lib/validations'
import { z } from 'zod'
import { checkRateLimit } from '@/services/rate-limiter'
import { rateLimited, serviceUnavailable } from '@/lib/api-handler'
import { getClientIp } from '@/lib/client-ip'
import logger from '@/lib/logger'
import { readBoundedRequestJson } from '@/services/http-utils'
import { startSsoSignIn } from '@/lib/sso'

/**
 * POST /api/v1/auth/sso/start
 *
 * Starts enterprise single sign-on from an email address. The email's domain
 * decides which identity provider owns the address; Supabase Auth answers with
 * the provider's sign-in URL and the browser is sent there.
 *
 * Body: { email: "someone@company.com", redirectTo?: "/dashboard" }
 *
 * Rate-limited like the magic-link route. GoTrue's own error text never reaches
 * the caller (anti-enumeration): a domain with no provider and a provider that
 * failed both answer the same generic message.
 */

const SsoStartSchema = z.object({
  email: z.string().min(3).max(254),
  redirectTo: z.string().max(400).optional(),
})

const SSO_START_LIMIT = 5
const SSO_START_WINDOW_MS = 60_000

export async function POST(req: NextRequest) {
  const ip = getClientIp(req.headers)
  let rate
  try {
    rate = await checkRateLimit(`sso-start:${ip}`, SSO_START_LIMIT, SSO_START_WINDOW_MS)
  } catch (err) {
    logger.error({ err, ip }, 'SSO start rate limiter unavailable')
    return serviceUnavailable('Authentication service temporarily unavailable')
  }
  if (!rate.allowed) {
    return rateLimited(Math.ceil((rate.resetAt - Date.now()) / 1000))
  }

  let body: unknown
  try { body = await readBoundedRequestJson(req, 4 * 1024) } catch {
    return NextResponse.json({ success: false, error: 'Invalid JSON body' }, { status: 400 })
  }

  const parsed = validateInput(SsoStartSchema, body)
  if ('error' in parsed) {
    return NextResponse.json({ success: false, error: 'Enter a valid work email address' }, { status: 400 })
  }

  const result = await startSsoSignIn(parsed.data.email, parsed.data.redirectTo)
  if (!result.ok) {
    logger.warn({ message: result.message }, 'Single sign-on could not be started')
    return NextResponse.json({ success: false, error: 'Single sign-on is not available for this email address' }, { status: 400 })
  }

  return NextResponse.json({ success: true, url: result.url })
}
