import { describe, it, expect } from 'bun:test'
import { onAccessTokenChange, setTokens, clearTokens } from '@/lib/api-client'
import { msUntilExpiry } from '@/hooks/use-canvas-socket'

function jwt(exp: number): string {
  const b64 = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')
  return `${b64({ alg: 'none' })}.${b64({ exp })}.sig`
}

describe('realtime token refresh', () => {
  it('notifies listeners on sign-in, refresh and sign-out, and stops after unsubscribe', () => {
    const seen: Array<string | null> = []
    const off = onAccessTokenChange(token => seen.push(token))
    setTokens('a')
    setTokens('b')
    clearTokens()
    off()
    setTokens('c')
    clearTokens()
    expect(seen).toEqual(['a', 'b', null])
  })

  it('a throwing listener never breaks token updates', () => {
    const off = onAccessTokenChange(() => { throw new Error('boom') })
    expect(() => setTokens('x')).not.toThrow()
    off()
    clearTokens()
  })

  it('reads the expiry from the JWT and falls back to 50 minutes when unreadable', () => {
    const inTenMinutes = Math.floor(Date.now() / 1000) + 600
    const ms = msUntilExpiry(jwt(inTenMinutes))
    expect(ms).toBeGreaterThan(590_000)
    expect(ms).toBeLessThanOrEqual(600_000)
    expect(msUntilExpiry(jwt(1))).toBe(0)
    expect(msUntilExpiry('not-a-jwt')).toBe(50 * 60_000)
    expect(msUntilExpiry(null)).toBe(50 * 60_000)
  })
})
