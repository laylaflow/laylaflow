import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { NextRequest } from 'next/server'
import { supabase, supabaseAdmin } from '@/lib/db'
import { POST } from '@/app/api/auth/route'
import { isDefinitivelyInvalidAuthSessionError } from '@/lib/auth-session'

const jwt = (method: string) => `h.${Buffer.from(JSON.stringify({ amr: [{ method }] })).toString('base64url')}.s`
let n = 0
const call = (body: unknown) => POST(new NextRequest('http://localhost/api/auth', {
  method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': `198.51.100.${(++n % 250) + 1}` }, body: JSON.stringify(body),
}))

const auth = supabase.auth as unknown as Record<string, unknown>
const admin = (supabaseAdmin.auth as unknown as { admin: Record<string, unknown> }).admin
const saved = { getUser: auth.getUser, refreshSession: auth.refreshSession, update: admin.updateUserById, signOut: admin.signOut }
let updated: Array<[string, unknown]>
let signedOut: Array<[string, unknown]>

beforeEach(() => {
  updated = []; signedOut = []
  auth.getUser = async () => ({ data: { user: { id: 'u1' } }, error: null })
  admin.updateUserById = async (id: string, attrs: unknown) => { updated.push([id, attrs]); return { error: null } }
  admin.signOut = async (t: string, scope: unknown) => { signedOut.push([t, scope]); return { error: null } }
})
afterEach(() => { auth.getUser = saved.getUser; auth.refreshSession = saved.refreshSession; admin.updateUserById = saved.update; admin.signOut = saved.signOut })

describe('reset-password', () => {
  test('a recovery token sets the password, signs out everywhere, clears the cookie', async () => {
    const res = await call({ action: 'reset-password', accessToken: jwt('recovery'), newPassword: 'Str0ngPassw0rd!' })
    expect(res.status).toBe(200)
    expect(updated).toEqual([['u1', { password: 'Str0ngPassw0rd!' }]])
    expect(signedOut[0][1]).toBe('global')
    expect(res.headers.get('set-cookie') || '').toContain('fp_refresh_token=;')
  })
  test('an ordinary password-login token is refused and nothing changes', async () => {
    const res = await call({ action: 'reset-password', accessToken: jwt('password'), newPassword: 'Str0ngPassw0rd!' })
    expect(res.status).toBe(403)
    expect(updated).toHaveLength(0)
  })
  test('a weak password or missing token is a 400', async () => {
    expect((await call({ action: 'reset-password', accessToken: jwt('recovery'), newPassword: 'x' })).status).toBe(400)
    expect((await call({ action: 'reset-password', newPassword: 'Str0ngPassw0rd!' })).status).toBe(400)
    expect(updated).toHaveLength(0)
  })
  test('an expired token is refused', async () => {
    auth.getUser = async () => ({ data: { user: null }, error: { message: 'expired' } })
    expect((await call({ action: 'reset-password', accessToken: jwt('recovery'), newPassword: 'Str0ngPassw0rd!' })).status).toBe(403)
    expect(updated).toHaveLength(0)
  })
})

describe('exchange-session', () => {
  test('trades a refresh token for a session and sets the HttpOnly cookie', async () => {
    auth.refreshSession = async () => ({ data: { session: { access_token: 'a', refresh_token: 'r2', expires_in: 3600, expires_at: 1 }, user: { id: 'u1' } }, error: null })
    const res = await call({ action: 'exchange-session', refreshToken: 'r1' })
    expect(res.status).toBe(200)
    expect(res.headers.get('set-cookie') || '').toContain('fp_refresh_token=r2')
    expect(JSON.stringify(await res.json())).not.toContain('r2')
  })
  test('a bad or missing refresh token is refused without a cookie', async () => {
    auth.refreshSession = async () => ({ data: { session: null, user: null }, error: { message: 'bad' } })
    const bad = await call({ action: 'exchange-session', refreshToken: 'nope' })
    expect(bad.status).toBeGreaterThanOrEqual(400)
    expect(bad.headers.get('set-cookie') || '').not.toContain('fp_refresh_token=nope')
    expect((await call({ action: 'exchange-session' })).status).toBeGreaterThanOrEqual(400)
  })
})


describe('logout revocation', () => {
  const logout = (cookie = 'fp_refresh_token=refresh-old') => POST(new NextRequest('http://localhost/api/auth', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': `203.0.113.${(++n % 250) + 1}`, cookie },
    body: JSON.stringify({ action: 'logout' }),
  }))

  test('revokes the current server session before clearing the HttpOnly cookie', async () => {
    auth.refreshSession = async () => ({ data: { session: { access_token: 'access-new', refresh_token: 'refresh-new' } }, error: null })
    const res = await logout()
    expect(res.status).toBe(200)
    expect(signedOut).toEqual([['access-new', 'local']])
    expect(res.headers.get('set-cookie') || '').toContain('fp_refresh_token=;')
  })

  test('retains the rotated refresh cookie and returns 503 when server revocation fails', async () => {
    auth.refreshSession = async () => ({ data: { session: { access_token: 'access-new', refresh_token: 'refresh-new' } }, error: null })
    admin.signOut = async () => ({ error: { status: 500, message: 'provider unavailable' } })
    const res = await logout()
    expect(res.status).toBe(503)
    expect(res.headers.get('set-cookie') || '').toContain('fp_refresh_token=refresh-new')
    expect(res.headers.get('set-cookie') || '').not.toContain('fp_refresh_token=;')
  })

  test('does not claim logout when refresh exchange fails transiently', async () => {
    auth.refreshSession = async () => ({ data: { session: null }, error: { status: 503, message: 'provider unavailable' } })
    const res = await logout()
    expect(res.status).toBe(503)
    expect(res.headers.get('set-cookie') || '').not.toContain('fp_refresh_token=;')
  })

  test('clears an already-invalid refresh session without pretending revocation succeeded', async () => {
    auth.refreshSession = async () => ({ data: { session: null }, error: { status: 400, message: 'invalid refresh token' } })
    const res = await logout()
    expect(res.status).toBe(200)
    expect(res.headers.get('set-cookie') || '').toContain('fp_refresh_token=;')
  })

  test('rejects oversized authentication bodies before action processing', async () => {
    const res = await POST(new NextRequest('http://localhost/api/auth', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.250' },
      body: JSON.stringify({ action: 'login', email: 'a@example.com', password: 'x'.repeat(40 * 1024) }),
    }))
    expect(res.status).toBe(400)
    expect((await res.json()).message).toContain('oversized')
  })
})

describe('auth session error classification', () => {
  test('only terminal client auth statuses are considered already-invalid sessions', () => {
    expect(isDefinitivelyInvalidAuthSessionError({ status: 400 })).toBe(true)
    expect(isDefinitivelyInvalidAuthSessionError({ status: 401 })).toBe(true)
    expect(isDefinitivelyInvalidAuthSessionError({ status: 403 })).toBe(true)
    expect(isDefinitivelyInvalidAuthSessionError({ status: 500 })).toBe(false)
    expect(isDefinitivelyInvalidAuthSessionError(new Error('network error'))).toBe(false)
    expect(isDefinitivelyInvalidAuthSessionError(null)).toBe(false)
  })
})
