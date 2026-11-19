import { NextResponse } from 'next/server'
import { getHealth } from '@/lib/health'

/**
 * GET /api/v1/health: bounded, unauthenticated health check.
 * Results are briefly cached (see lib/health) to prevent monitoring bursts from creating
 * dependency connection storms while retaining rapid failure detection.
 */
export async function GET() {
  const { payload, httpStatus } = await getHealth()
  return NextResponse.json(payload, {
    status: httpStatus,
    headers: {
      'Cache-Control': 'no-store, no-cache, must-revalidate',
      'X-Health-Status': payload.status,
    },
  })
}
