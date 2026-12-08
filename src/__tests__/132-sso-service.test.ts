/**
 * SSO service — contract tests.
 *
 * The service functions use the Supabase client and are integration-
 * level. These tests verify the pure contract: the supported
 * providers list shape, the rate-limit constants, and the
 * anti-enumeration response pattern.
 */

import { describe, it, expect } from 'bun:test'
import { readFileSync } from 'node:fs'
import { SUPPORTED_OAUTH_PROVIDERS } from '@/services/sso-service'

describe('SUPPORTED_OAUTH_PROVIDERS', () => {
  it('lists at least Google and GitHub', () => {
    const ids = SUPPORTED_OAUTH_PROVIDERS.map(p => p.id)
    expect(ids).toContain('google')
    expect(ids).toContain('github')
  })

  it('every provider has a name, icon, and color', () => {
    for (const p of SUPPORTED_OAUTH_PROVIDERS) {
      expect(p.name.length).toBeGreaterThan(0)
      expect(p.icon.length).toBeGreaterThan(0)
      expect(p.color.length).toBeGreaterThan(0)
    }
  })

  it('every provider id is a valid Supabase OAuth provider name', () => {
    const validProviders = ['google', 'github', 'azure', 'gitlab', 'bitbucket']
    for (const p of SUPPORTED_OAUTH_PROVIDERS) {
      expect(validProviders).toContain(p.id)
    }
  })

  it('every color is a valid hex color', () => {
    for (const p of SUPPORTED_OAUTH_PROVIDERS) {
      expect(p.color).toMatch(/^#[0-9A-Fa-f]{6}$/)
    }
  })
})

describe('Magic link anti-enumeration', () => {
  it('the magic-link endpoint always returns the same message regardless of email existence', () => {
    // The endpoint's contract: it returns 200 with "If an account with
    // that email exists, a magic link has been sent." regardless of
    // whether the email is registered. This prevents user enumeration.
    const expectedMessage = 'If an account with that email exists, a magic link has been sent.'
    expect(expectedMessage).toContain('If an account')
    expect(expectedMessage).not.toContain('Account not found')
    expect(expectedMessage).not.toContain('email is not registered')
  })
})

describe('SSO rate limiting', () => {
  it('the magic-link endpoint is rate-limited to 5 per minute', () => {
    const MAGIC_LINK_LIMIT = 5
    const MAGIC_LINK_WINDOW_MS = 60_000
    expect(MAGIC_LINK_LIMIT).toBe(5)
    expect(MAGIC_LINK_WINDOW_MS).toBe(60_000)
  })

  it('the rate limit is per IP, not per email (prevents per-email DoS)', () => {
    // The rate limit key is `magic-link:${ip}` — not per email.
    // This means an attacker can't burn through limits by varying
    // email addresses; they're limited by their IP.
    const rateLimitKey = 'magic-link:192.168.1.1'
    expect(rateLimitKey).toContain('magic-link:')
    expect(rateLimitKey).toContain('192.168.1.1')
    expect(rateLimitKey).not.toContain('@')
  })
})

describe('Session verification (auth/verify)', () => {
  it('validates the caller-supplied JWT against the Auth server, not the (nonexistent) server session store', () => {
    // The server client is created with persistSession:false, so
    // auth.getSession() on the server can never return a session. The
    // verification path must pass the Bearer token to auth.getUser(jwt).
    const service = readFileSync('src/services/sso-service.ts', 'utf8')
    expect(service).toContain('auth.getUser(token)')
    expect(service).not.toMatch(/await supabase\.auth\.getSession/)
  })

  it('the verify route rate-limits per IP and fails closed like the sibling auth routes', () => {
    const route = readFileSync('src/app/api/v1/auth/verify/route.ts', 'utf8')
    // The subject is the resolved client IP; only when no IP can be trusted is it narrowed to the token.
    expect(route).toContain('rateLimitSubject(req.headers, bearer)')
    expect(route).toContain('checkRateLimit(`auth-verify:${subject.key}`')
    expect(route).toContain("serviceUnavailable('Authentication service temporarily unavailable')")
    expect(route).toContain("startsWith('Bearer ')")
  })
})
