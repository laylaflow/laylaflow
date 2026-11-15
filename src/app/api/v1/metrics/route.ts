import { renderPrometheusMetrics, incrementCounter } from '@/lib/metrics'
import { NextResponse } from 'next/server'

/**
 * GET /api/v1/metrics
 *
 * Prometheus scrape endpoint. Returns process-level + application
 * metrics in Prometheus text format.
 *
 * Strictly additive: a new route. No existing route is modified.
 *
 * This endpoint is intentionally unauthenticated (Prometheus scrapes
 * it from outside). If you need auth, put a basic-auth proxy in front
 * (Caddy, nginx, or Prometheus's own bearer token config).
 *
 * The endpoint also increments a `flowpilot_metrics_scrapes_total`
 * counter so you can see how often Prometheus is scraping.
 */

export async function GET() {
  incrementCounter('flowpilot_metrics_scrapes_total')
  const body = renderPrometheusMetrics()
  return new NextResponse(body, {
    status: 200,
    headers: {
      'Content-Type': 'text/plain; version=0.0.4; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  })
}
