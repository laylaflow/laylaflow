import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'bun:test'
import { oauthStateCookieOptions, oauthStateMatchesCookie, OAUTH_STATE_COOKIE } from '@/lib/oauth-state-cookie'

const read = (rel: string) => readFileSync(join(import.meta.dir, rel), 'utf8')

describe('OAuth state is bound to the starting browser', () => {
  it('matches only an identical cookie value', () => {
    const state = 'a'.repeat(64)
    expect(oauthStateMatchesCookie(state, state)).toBe(true)
    expect(oauthStateMatchesCookie('b'.repeat(64), state)).toBe(false)
    expect(oauthStateMatchesCookie(state.slice(0, 63), state)).toBe(false)
    expect(oauthStateMatchesCookie(undefined, state)).toBe(false)
    expect(oauthStateMatchesCookie('', state)).toBe(false)
    expect(oauthStateMatchesCookie(state, null)).toBe(false)
  })

  it('uses an HttpOnly, SameSite=Lax cookie scoped to the OAuth routes and limited to 10 minutes', () => {
    const options = oauthStateCookieOptions()
    expect(options.name).toBe(OAUTH_STATE_COOKIE)
    expect(options.httpOnly).toBe(true)
    expect(options.sameSite).toBe('lax')
    expect(options.path).toBe('/api/v1/oauth')
    expect(options.maxAge).toBe(600)
    expect(oauthStateCookieOptions(0).maxAge).toBe(0)
  })

  it('authorize sets the cookie with the same state value it stores', () => {
    const source = read('../app/api/v1/oauth/authorize/route.ts')
    expect(source).toContain('response.cookies.set({ ...oauthStateCookieOptions(), value: state })')
  })

  it('callback verifies the cookie before it consumes the state or touches the database', () => {
    // Source contract: calling the route needs the Next.js runtime and a database.
    const source = read('../app/api/v1/oauth/callback/route.ts')
    const check = source.indexOf('oauthStateMatchesCookie(request.cookies.get(OAUTH_STATE_COOKIE)?.value, state)')
    const consume = source.indexOf("rpc('consume_oauth_state'")
    expect(check).toBeGreaterThan(-1)
    expect(check).toBeLessThan(consume)
    expect(source).toContain('clearStateCookie(')
  })
})
