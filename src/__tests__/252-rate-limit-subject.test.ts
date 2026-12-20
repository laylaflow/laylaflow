import { describe, expect, mock, test } from 'bun:test'

// The helper only logs a proxy-misconfiguration warning; a stub keeps the test free of pino.
// Bun's mock.module is process-wide, so keep every real export (other files import redactUrlCredentials from here).
const realLogger = await import('@/lib/logger')
mock.module('@/lib/logger', () => ({ ...realLogger, default: { error() {}, warn() {}, info() {}, debug() {} } }))
const { rateLimitSubject } = await import('@/lib/rate-limit-subject')

const h = (o: Record<string, string>) => new Headers(o)

describe('rate-limit subject for unauthenticated endpoints', () => {
  test('a resolved client IP is used unchanged, whatever the identifier', () => {
    const s = rateLimitSubject(h({ 'x-forwarded-for': '203.0.113.9' }), 'a@b.com', 1)
    expect(s).toEqual({ key: '203.0.113.9', unresolved: false })
  })

  test('unresolved + identifier: one bucket per identifier, never the raw value', () => {
    const a = rateLimitSubject(h({}), 'Alice@Example.com ', 1)
    const b = rateLimitSubject(h({}), 'alice@example.com', 1)
    const c = rateLimitSubject(h({}), 'bob@example.com', 1)
    expect(a.unresolved).toBe(true)
    expect(a.key).toBe(b.key) // normalised
    expect(a.key).not.toBe(c.key) // one noisy account/path does not exhaust everyone else's budget
    expect(a.key).toMatch(/^unknown:[0-9a-f]{24}$/)
    expect(a.key).not.toContain('alice')
  })

  test('unresolved without identifier falls back to the shared unknown key', () => {
    expect(rateLimitSubject(h({}), undefined, 1)).toEqual({ key: 'unknown', unresolved: true })
    expect(rateLimitSubject(h({}), '   ', 1)).toEqual({ key: 'unknown', unresolved: true })
  })

  test('TRUSTED_PROXY_HOPS=0 ignores spoofable forwarding headers and narrows by identifier', () => {
    const s = rateLimitSubject(h({ 'x-forwarded-for': '1.1.1.1' }), 'stripe-webhook', 0)
    expect(s.unresolved).toBe(true)
    expect(s.key).toMatch(/^unknown:/)
  })
})
