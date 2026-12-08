import { describe, expect, test } from 'bun:test'
import { tokenCameFromOneTimeLink } from '@/lib/auth-links'
import { describeAuthLinkError, parseAuthLinkHash } from '@/lib/auth-link-params'

const jwt = (claims: unknown) => `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`

describe('one-time link detection', () => {
  test('accepts recovery and otp sign-ins, in object or string form', () => {
    expect(tokenCameFromOneTimeLink(jwt({ amr: [{ method: 'recovery' }] }))).toBe(true)
    expect(tokenCameFromOneTimeLink(jwt({ amr: [{ method: 'otp' }] }))).toBe(true)
    expect(tokenCameFromOneTimeLink(jwt({ amr: ['recovery'] }))).toBe(true)
  })
  test('rejects password, oauth, missing and malformed tokens', () => {
    expect(tokenCameFromOneTimeLink(jwt({ amr: [{ method: 'password' }] }))).toBe(false)
    expect(tokenCameFromOneTimeLink(jwt({ amr: [{ method: 'oauth' }] }))).toBe(false)
    expect(tokenCameFromOneTimeLink(jwt({}))).toBe(false)
    expect(tokenCameFromOneTimeLink('nonsense')).toBe(false)
    expect(tokenCameFromOneTimeLink('a.!!!.c')).toBe(false)
  })
})

describe('link fragment parsing', () => {
  test('reads tokens with or without the leading #', () => {
    const p = parseAuthLinkHash('#access_token=a&refresh_token=r&type=recovery')
    expect(p).toMatchObject({ accessToken: 'a', refreshToken: 'r', type: 'recovery', errorCode: null })
    expect(parseAuthLinkHash('access_token=a').accessToken).toBe('a')
  })
  test('reads errors and never echoes provider text as the message', () => {
    const p = parseAuthLinkHash('#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid')
    expect(p.errorCode).toBe('otp_expired')
    expect(describeAuthLinkError(p.errorCode)).not.toContain('Email link')
    expect(describeAuthLinkError('otp_expired')).toContain('expired')
    expect(describeAuthLinkError(null)).toContain('could not be used')
  })
})
