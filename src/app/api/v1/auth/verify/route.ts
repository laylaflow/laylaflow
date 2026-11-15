import { NextRequest, NextResponse } from 'next/server'
import { verifyMagicLinkSession } from '@/services/sso-service'

/**
 * GET /api/v1/auth/verify
 *
 * Verifies the current session after a magic link or OAuth redirect.
 * Called by the frontend after the user clicks the magic link or is
 * redirected back from the OAuth provider.
 *
 * Strictly additive: a new route. No existing route is modified.
 */

export async function GET(_req: NextRequest) {
  const result = await verifyMagicLinkSession()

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
