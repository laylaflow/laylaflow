/**
 * Metrics scrape-token gate (AUDIT L-3 fix).
 *
 * /api/v1/metrics exposes process internals (uptime, RSS, heap) and was
 * previously public. It is now token-gated in production: METRICS_SCRAPE_TOKEN
 * must be configured (503 when missing) and scrapes must present it as a
 * bearer token (401 otherwise). Outside production the endpoint stays open
 * for local stacks.
 */

import { describe, it, expect, afterEach, beforeEach } from 'bun:test'
import { supabaseAdmin } from '@/lib/db'

const savedToken = process.env.METRICS_SCRAPE_TOKEN
const env = process.env as { NODE_ENV?: string }
const savedNodeEnv = env.NODE_ENV

const realRpc = (supabaseAdmin as unknown as { rpc: unknown }).rpc
// The scrape refreshes database gauges; keep these tests off the network by failing that read locally.

beforeEach(() => {
  ;(supabaseAdmin as unknown as { rpc: unknown }).rpc = async () => ({ data: null, error: { message: 'stubbed in metrics gate test' } })
})

afterEach(() => {
  env.NODE_ENV = savedNodeEnv
  ;(supabaseAdmin as unknown as { rpc: unknown }).rpc = realRpc
  if (savedToken === undefined) delete process.env.METRICS_SCRAPE_TOKEN
  else process.env.METRICS_SCRAPE_TOKEN = savedToken
})

async function get(headers?: Record<string, string>) {
  const { GET } = await import('@/app/api/v1/metrics/route')
  return GET(new Request('https://app.test/api/v1/metrics', { headers }))
}

describe('metrics scrape token gate', () => {
  it('stays open outside production', async () => {
    env.NODE_ENV = 'development'
    delete process.env.METRICS_SCRAPE_TOKEN
    const res = await get()
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toContain('text/plain')
  })

  it('fails closed with 503 in production when no token is configured', async () => {
    env.NODE_ENV = 'production'
    delete process.env.METRICS_SCRAPE_TOKEN
    const res = await get()
    expect(res.status).toBe(503)
  })

  it('rejects missing and wrong bearer tokens in production', async () => {
    env.NODE_ENV = 'production'
    process.env.METRICS_SCRAPE_TOKEN = 'scrape-secret-1'
    expect((await get()).status).toBe(401)
    expect((await get({ authorization: 'Bearer wrong-token' })).status).toBe(401)
  })

  it('accepts the configured bearer token and serves the exposition format', async () => {
    env.NODE_ENV = 'production'
    process.env.METRICS_SCRAPE_TOKEN = 'scrape-secret-1'
    const res = await get({ authorization: 'Bearer scrape-secret-1' })
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toContain('text/plain')
    expect(await res.text()).toContain('laylaflow_')
  })
})
