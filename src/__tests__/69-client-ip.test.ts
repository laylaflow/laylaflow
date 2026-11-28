import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { getClientIp, trustedProxyHops } from '@/lib/client-ip'

const h = (o: Record<string, string>) => new Headers(o)

describe('client IP resolution', () => {
  test('one trusted proxy: uses the rightmost forwarded entry, not a client-supplied leftmost one', () => {
    expect(getClientIp(h({ 'x-forwarded-for': '6.6.6.6, 203.0.113.9' }), 1)).toBe('203.0.113.9')
  })
  test('rotating a spoofed leftmost value does not change the key', () => {
    const a = getClientIp(h({ 'x-forwarded-for': '1.1.1.1, 203.0.113.9' }), 1)
    const b = getClientIp(h({ 'x-forwarded-for': '2.2.2.2, 203.0.113.9' }), 1)
    expect(a).toBe(b)
  })
  test('two trusted hops skips the inner proxy address', () => {
    expect(getClientIp(h({ 'x-forwarded-for': '6.6.6.6, 198.51.100.4, 10.0.0.2' }), 2)).toBe('198.51.100.4')
  })
  test('hops greater than the chain length falls back to the first entry', () => {
    expect(getClientIp(h({ 'x-forwarded-for': '198.51.100.4' }), 3)).toBe('198.51.100.4')
  })
  test('zero hops ignores forwarding headers entirely', () => {
    expect(getClientIp(h({ 'x-forwarded-for': '1.1.1.1', 'x-real-ip': '2.2.2.2' }), 0)).toBe('unknown')
  })
  test('falls back to x-real-ip, rejects non-IP junk, supports IPv6', () => {
    expect(getClientIp(h({ 'x-real-ip': '203.0.113.7' }), 1)).toBe('203.0.113.7')
    expect(getClientIp(h({ 'x-forwarded-for': 'not-an-ip', 'x-real-ip': 'also bad' }), 1)).toBe('unknown')
    expect(getClientIp(h({ 'x-forwarded-for': '2001:db8::1' }), 1)).toBe('2001:db8::1')
    expect(getClientIp(h({}), 1)).toBe('unknown')
  })
  test('TRUSTED_PROXY_HOPS parsing: default 1, valid values, bad values fall back to 1', () => {
    expect(trustedProxyHops({})).toBe(1)
    expect(trustedProxyHops({ TRUSTED_PROXY_HOPS: '0' })).toBe(0)
    expect(trustedProxyHops({ TRUSTED_PROXY_HOPS: '2' })).toBe(2)
    expect(trustedProxyHops({ TRUSTED_PROXY_HOPS: 'abc' })).toBe(1)
    expect(trustedProxyHops({ TRUSTED_PROXY_HOPS: '-1' })).toBe(1)
  })
  test('rate-limited public routes and audit log use the shared resolver', () => {
    for (const p of ['src/app/api/auth/route.ts', 'src/app/api/webhooks/route.ts', 'src/lib/api-handler.ts']) {
      const s = readFileSync(p, 'utf8')
      expect(s).toContain("@/lib/client-ip")
      expect(s).not.toMatch(/x-forwarded-for[^\n]*split\(','\)\[0\]/i)
    }
  })
})
