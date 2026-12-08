import { NextRequest, NextResponse } from 'next/server'
import { signInWithOAuthProvider, SUPPORTED_OAUTH_PROVIDERS } from '@/services/sso-service'
import { validateInput } from '@/lib/validations'
import { z } from 'zod'
import { checkRateLimit } from '@/services/rate-limiter'
import { rateLimited, serviceUnavailable } from '@/lib/api-handler'
import { getClientIp } from '@/lib/client-ip'
import logger from '@/lib/logger'
import { readBoundedRequestJson } from '@/services/http-utils'

/**
 * POST /api/v1/auth/oauth
 *
 * Initiates OAuth login with a provider (Google, GitHub, Microsoft, etc.).
 * Returns the OAuth provider's consent URL that the browser should
 * redirect to.
 *
 * AUDIT fix (L-5): rate-limited per caller IP like every sibling auth
 * route — it builds consent URLs and hits the provider, so an unthrottled
 * loop is an abuse vector. Fail closed when the limiter is unavailable.
 *
 * Strictly additive: a new route. No existing route is modified.
 *
 * Body:
 *   { provider: "google" | "github" | "azure" | "gitlab" | "bitbucket" }
 */

const OAuthSchema = z.object({
  provider: z.enum(['google', 'github', 'azure', 'gitlab', 'bitbucket']),
})

const OAUTH_INITIATE_LIMIT = 30
const OAUTH_INITIATE_WINDOW_MS = 60_000

export async function POST(req: NextRequest) {
  const ip = getClientIp(req.headers)
  let rate
  try {
    rate = await checkRateLimit(`auth-oauth:${ip}`, OAUTH_INITIATE_LIMIT, OAUTH_INITIATE_WINDOW_MS)
  } catch (err) {
    logger.error({ err, ip }, 'OAuth initiate rate limiter unavailable')
    return serviceUnavailable('Authentication service temporarily unavailable')
  }
  if (!rate.allowed) {
    return rateLimited(Math.ceil((rate.resetAt - Date.now()) / 1000))
  }

  let body: unknown
  try { body = await readBoundedRequestJson(req, 4 * 1024) } catch {
    return NextResponse.json({ success: false, error: 'Invalid JSON body' }, { status: 400 })
  }

  const parsed = validateInput(OAuthSchema, body)
  if ('error' in parsed) {
    return NextResponse.json({ success: false, error: parsed.error }, { status: 400 })
  }

  const result = await signInWithOAuthProvider(parsed.data.provider)

  if (!result.success || !result.url) {
    return NextResponse.json({ success: false, error: result.error ?? 'OAuth initialization failed' }, { status: 400 })
  }

  return NextResponse.json({ success: true, url: result.url })
}

/**
 * GET /api/v1/auth/oauth
 *
 * Returns the list of supported OAuth providers. Used by the login
 * UI to render the provider buttons.
 */
export async function GET() {
  return NextResponse.json({
    success: true,
    providers: SUPPORTED_OAUTH_PROVIDERS,
  })
}
