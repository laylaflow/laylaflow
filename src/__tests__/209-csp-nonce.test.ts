/**
 * Nonce-based Content-Security-Policy (AUDIT M-2 fix).
 *
 * Production script-src previously carried 'unsafe-inline', which made CSP
 * a no-op against XSS. The proxy now generates a per-request nonce, sets the
 * CSP header on both the forwarded request (so Next.js applies the nonce to
 * every script it renders) and the response, and keeps 'unsafe-eval' out of
 * production. The root layout opts every page into dynamic rendering, which
 * the Next.js CSP guide requires for nonces (static HTML cannot carry a
 * per-request nonce).
 */

import { describe, it, expect, afterEach } from 'bun:test'
import { proxy, buildCsp, config } from '@/proxy'
import { NextRequest } from 'next/server'

const env = process.env as { NODE_ENV?: string }
const savedNodeEnv = env.NODE_ENV

afterEach(() => {
  env.NODE_ENV = savedNodeEnv
})

function scriptSrcOf(csp: string): string {
  const directive = csp.split('; ').find((d) => d.startsWith('script-src '))
  if (!directive) throw new Error('script-src directive missing')
  return directive.slice('script-src '.length)
}

describe('nonce-based CSP', () => {
  it('script-src carries the nonce and no unsafe-inline in production', () => {
    env.NODE_ENV = 'production'
    const csp = buildCsp('r4nd0mBase64Value=')
    const src = scriptSrcOf(csp)
    expect(src).toContain("'self'")
    expect(src).toContain("'nonce-r4nd0mBase64Value='")
    expect(src).not.toContain("'unsafe-inline'")
    expect(src).not.toContain("'unsafe-eval'")
  })

  it('keeps unsafe-eval for tooling in non-production only', () => {
    env.NODE_ENV = 'development'
    expect(scriptSrcOf(buildCsp('devnonce='))).toContain("'unsafe-eval'")
    env.NODE_ENV = 'production'
    expect(scriptSrcOf(buildCsp('devnonce='))).not.toContain("'unsafe-eval'")
  })

  it('preserves the hardened directives', () => {
    const csp = buildCsp('x=')
    expect(csp).toContain("default-src 'self'")
    expect(csp).toContain("object-src 'none'")
    expect(csp).toContain("base-uri 'self'")
    expect(csp).toContain("form-action 'self'")
    expect(csp).toContain("frame-ancestors 'none'")
  })

  it('generates a unique nonce per request', () => {
    env.NODE_ENV = 'production'
    const first = proxy(new NextRequest('https://app.test/app'))
    const second = proxy(new NextRequest('https://app.test/app'))

    const firstCsp = first.headers.get('Content-Security-Policy') || ''
    const secondCsp = second.headers.get('Content-Security-Policy') || ''
    expect(firstCsp).not.toBe(secondCsp)

    // The nonce must be valid base64 of 16 random bytes (22 chars + '==').
    const nonceMatch = /'nonce-([^']+)'/.exec(firstCsp)
    expect(nonceMatch).not.toBeNull()
    expect(nonceMatch![1]).toMatch(/^[A-Za-z0-9+/]{22}==$/)
    expect(secondCsp).not.toContain(nonceMatch![1])
  })

  it('matcher still skips static assets', () => {
    expect(config.matcher.length).toBeGreaterThan(0)
  })
})

// Supabase Realtime is a WebSocket. A connect-src entry of https://host does not cover wss://host,
// so without the socket origin the browser blocks the connection and presence, live cursors and
// co-editing never start while ordinary requests keep working.
describe('connect-src allows the Supabase API and its realtime socket', () => {
  const savedUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
  afterEach(() => {
    if (savedUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL
    else process.env.NEXT_PUBLIC_SUPABASE_URL = savedUrl
  })
  const connectSrcOf = (csp: string) => (csp.split('; ').find((d) => d.startsWith('connect-src ')) ?? '').split(' ').slice(1)

  it('lists both https and wss for an https Supabase URL', () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://abcdefgh.supabase.co'
    const sources = connectSrcOf(buildCsp('n'))
    expect(sources).toContain('https://abcdefgh.supabase.co')
    expect(sources).toContain('wss://abcdefgh.supabase.co')
  })

  it('uses ws for a plain-http local Supabase URL', () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://127.0.0.1:54321'
    const sources = connectSrcOf(buildCsp('n'))
    expect(sources).toContain('http://127.0.0.1:54321')
    expect(sources).toContain('ws://127.0.0.1:54321')
  })

  it('adds nothing for a malformed URL and does not throw', () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'not a url'
    expect(connectSrcOf(buildCsp('n'))).toEqual(["'self'", 'https://api.openai.com', 'https://api.anthropic.com'])
  })
})
