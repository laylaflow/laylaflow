import { afterEach, describe, expect, test } from 'bun:test'
import { supabaseAdmin } from '@/lib/db'
import { GET } from '@/app/api/v1/health/route'
import sitemap from '@/app/sitemap'
import { readFileSync } from 'node:fs'

const original = (supabaseAdmin as any).from
afterEach(() => { (supabaseAdmin as any).from = original })

describe('shared health check', () => {
  test('the endpoint still answers with status and checks and sets the status header', async () => {
    ;(supabaseAdmin as any).from = () => ({ select: () => ({ limit: () => ({ maybeSingle: async () => ({ error: null }) }) }) })
    const res = await GET()
    const body = await res.json()
    expect(['healthy', 'degraded', 'unhealthy']).toContain(body.status)
    expect(res.headers.get('x-health-status')).toBe(body.status)
    expect(Object.keys(body.checks)).toEqual(expect.arrayContaining(['env', 'database', 'redis']))
    expect(res.headers.get('cache-control')).toContain('no-store')
  })
})

describe('status page', () => {
  test('is in the sitemap and is not linked from the footer', () => {
    expect(sitemap().some(e => e.url.endsWith('/status'))).toBe(true)
    expect(readFileSync('src/components/site/site-chrome.tsx', 'utf8')).not.toContain('href="/status"')
  })
  test('never prints raw check errors or latency, only friendly names and states', () => {
    const page = readFileSync('src/app/status/page.tsx', 'utf8')
    expect(page).not.toContain('.error')
    expect(page).not.toContain('latencyMs')
    expect(page).toContain("dynamic = 'force-dynamic'")
  })
})
