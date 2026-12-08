import { NextResponse } from 'next/server'

/**
 * GET /api/v1/live: process liveness only.
 * Keep this independent of Supabase, Redis, and application migrations so the
 * platform can distinguish a running web process from dependency readiness.
 */
export function GET() {
  return NextResponse.json(
    { status: 'ok' },
    { status: 200, headers: { 'Cache-Control': 'no-store' } },
  )
}
