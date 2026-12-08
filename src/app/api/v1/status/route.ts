import { NextRequest, NextResponse } from 'next/server'
import { checkRateLimit } from '@/services/rate-limiter'
import { getClientIp } from '@/lib/client-ip'
import { rateLimited } from '@/lib/api-handler'
import { getStatusSnapshot } from '@/services/status-check'

/**
 * GET /api/v1/status — public status snapshot.
 *
 * Unauthenticated (uptime pages and status-site monitors hit it from
 * outside). Rate-limited per IP via the existing limiter. The response
 * is cacheable at the edge for 30 seconds; a short in-memory cache in
 * the service guards against CDN-cache-miss bursts.
 *
 * The body is a fixed shape with NO operational detail beyond
 * per-component booleans and a timestamp:
 *
 *   {
 *     status:    'ok' | 'degraded' | 'down',
 *     database:  boolean,
 *     queue:     boolean,
 *     worker:    boolean,
 *     timestamp: string
 *   }
 *
 * No versions, hostnames, counts, organization data, or error text.
 *
 * Strictly additive: a new route. No existing route is modified.
 */
export async function GET(req: NextRequest) {
  // Per-IP rate limit so a single client cannot hammer the endpoint or
  // amplify a dependency failure into a self-inflicted outage. The
  // bucket is its own `rl:status:` namespace so it does not share
  // budget with the public webhook endpoint or the auth routes.
  const ip = getClientIp(req.headers)
  try {
    const rate = await checkRateLimit(`rl:status:${ip}`, 30, 60_000)
    if (!rate.allowed) {
      return rateLimited(Math.ceil((rate.resetAt - Date.now()) / 1000))
    }
  } catch {
    // If the limiter itself is unavailable, fail open: a status
    // endpoint that returns 503 because its rate-limiter crashed is
    // worse than no rate limit at all. The next request will retry.
  }

  const snapshot = await getStatusSnapshot()

  // Always 200 for ok/degraded/down — the body's `status` field
  // communicates the operational state. (A 503 would make some
  // monitoring tools treat ANY degraded state as a hard outage and
  // page on-call for transient blips. The body's status field is the
  // contract; the HTTP status is just "the endpoint itself is
  // responding".)
  return NextResponse.json(snapshot, {
    status: 200,
    headers: {
      // Public, edge-cacheable for 30s. `must-revalidate` so a stale
      // cached entry is not served past the max-age without a fresh
      // re-validation.
      'Cache-Control': 'public, max-age=30, must-revalidate',
    },
  })
}
