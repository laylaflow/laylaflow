import { NextRequest, NextResponse } from 'next/server'
import { signInWithOAuthProvider, SUPPORTED_OAUTH_PROVIDERS } from '@/services/sso-service'
import { validateInput } from '@/lib/validations'
import { z } from 'zod'

/**
 * POST /api/v1/auth/oauth
 *
 * Initiates OAuth login with a provider (Google, GitHub, Microsoft, etc.).
 * Returns the OAuth provider's consent URL that the browser should
 * redirect to.
 *
 * Strictly additive: a new route. No existing route is modified.
 *
 * Body:
 *   { provider: "google" | "github" | "azure" | "gitlab" | "bitbucket" }
 */

const OAuthSchema = z.object({
  provider: z.enum(['google', 'github', 'azure', 'gitlab', 'bitbucket']),
})

export async function POST(req: NextRequest) {
  let body: unknown
  try { body = await req.json() } catch {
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
