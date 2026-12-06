import { renderPrometheusMetrics, incrementCounter } from '@/lib/metrics'
import { refreshOperationalMetrics } from '@/services/operational-metrics'
import { NextResponse } from 'next/server'
import crypto from 'node:crypto'

/**
 * GET /api/v1/metrics
 *
 * Prometheus scrape endpoint. Returns process-level + application
 * metrics in Prometheus text format.
 *
 * AUDIT fix (L-3): this endpoint previously served process internals
 * (uptime, RSS, heap) to unauthenticated scrapers — a fingerprinting
 * surface. It is now token-gated in production:
 *
 * - set METRICS_SCRAPE_TOKEN in the environment and scrape with
 *   `Authorization: Bearer <METRICS_SCRAPE_TOKEN>`;
 * - when the token is not configured in production, the endpoint
 *   fails closed with 503 (the same posture as the rate limiter) so
 *   a deployment can never silently expose metrics;
 * - outside production the endpoint stays open for local stacks.
 *
 * The token comparison is constant-time over SHA-256 digests so the
 * check does not leak token length or prefix matches.
 *
 * The endpoint also increments a `laylaflow_metrics_scrapes_total`
 * counter so you can see how often Prometheus is scraping.
 */

function bearerTokenProvided(request: Request): string | null {
  const header = request.headers.get('authorization') || ''
  const match = /^Bearer\s+(.+)$/i.exec(header.trim())
  return match ? match[1].trim() : null
}

function tokenMatches(provided: string, expected: string): boolean {
  const a = crypto.createHash('sha256').update(provided, 'utf8').digest()
  const b = crypto.createHash('sha256').update(expected, 'utf8').digest()
  return crypto.timingSafeEqual(a, b)
}

export async function GET(request: Request) {
  const expected = process.env.METRICS_SCRAPE_TOKEN
  if (process.env.NODE_ENV === 'production') {
    if (!expected) {
      return NextResponse.json(
        { success: false, error: 'Metrics scraping requires METRICS_SCRAPE_TOKEN to be configured' },
        { status: 503 },
      )
    }
    const provided = bearerTokenProvided(request)
    if (!provided || !tokenMatches(provided, expected)) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized' },
        { status: 401, headers: { 'WWW-Authenticate': 'Bearer' } },
      )
    }
  }

  incrementCounter('laylaflow_metrics_scrapes_total')
  // Queue, dead-letter, approval and office gauges come from the database; a failed refresh never fails the scrape.
  await refreshOperationalMetrics()
  const body = renderPrometheusMetrics()
  return new NextResponse(body, {
    status: 200,
    headers: {
      'Content-Type': 'text/plain; version=0.0.4; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  })
}
