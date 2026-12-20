import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { NextRequest } from 'next/server'
import { supabase, supabaseAdmin, setAuthClientFactoryForTest } from '@/lib/db'
// Sign-in calls use a per-request client in production; here they go to the stubbed shared one.
beforeAll(() => setAuthClientFactoryForTest(() => supabase))
afterAll(() => setAuthClientFactoryForTest(null))
import { POST } from '@/app/api/auth/route'
import { MFA_TICKET_TTL_MS, issueMfaTicket, openMfaTicket } from '@/services/mfa-ticket'
import {
  consumeRecoveryCode, generateRecoveryCodes, hashRecoveryCode, invalidateMfaCache, mustStepUp,
  normalizeRecoveryCode, replaceRecoveryCodes, tokenAal,
} from '@/lib/mfa'
import { createFakeDb, startSessionAuth, type Tables } from './session-route-fixture'

const jwt = (claims: Record<string, unknown>) => `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`
const aal1 = jwt({ aal: 'aal1', sub: 'u1' })
const aal2 = jwt({ aal: 'aal2', sub: 'u1' })

const tables: Tables = {}
const fake = createFakeDb(tables)
const auth = supabase.auth as unknown as Record<string, unknown>
const admin = (supabaseAdmin.auth as unknown as { admin: { mfa: Record<string, unknown> } & Record<string, unknown> }).admin
const saved = { from: (supabaseAdmin as any).from, signIn: auth.signInWithPassword, getUser: auth.getUser, refresh: auth.refreshSession, list: admin.mfa.listFactors, del: admin.mfa.deleteFactor, fetch: globalThis.fetch }
let factors: Array<{ id: string; status: string; factor_type: string }> = []
let deleted: string[] = []
let goTrueCode = '123456'
let n = 400
let uid = 'u1'
let counter = 0
const call = (body: unknown) => POST(new NextRequest('http://localhost/api/auth', { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': `192.0.2.${(++n % 250) + 1}` }, body: JSON.stringify(body) }))

beforeAll(() => { process.env.CREDENTIAL_ENCRYPTION_KEY ||= '0123456789abcdef'.repeat(4) })
beforeEach(() => {
  uid = `user-${++counter}`
  tables.mfa_recovery_codes = []; factors = []; deleted = []; goTrueCode = '123456'; invalidateMfaCache()
  ;(supabaseAdmin as any).from = fake.from
  admin.mfa.listFactors = async () => ({ data: { factors }, error: null })
  admin.mfa.deleteFactor = async ({ id }: { id: string }) => { deleted.push(id); factors = factors.filter(f => f.id !== id); return { error: null } }
  auth.signInWithPassword = async () => ({ data: { user: { id: uid }, session: { access_token: aal1, refresh_token: 'r-aal1', expires_in: 3600, expires_at: 1 } }, error: null })
  auth.getUser = async () => ({ data: { user: { id: 'u1' } }, error: null })
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url)
    if (u.endsWith('/challenge')) return Response.json({ id: 'ch1' })
    if (u.endsWith('/verify')) {
      const code = JSON.parse(String(init?.body)).code
      return code === goTrueCode ? Response.json({ access_token: aal2, refresh_token: 'r-aal2', expires_in: 3600, expires_at: 2 }) : Response.json({ msg: 'Invalid TOTP code entered' }, { status: 400 })
    }
    return saved.fetch(url as never, init)
  }) as typeof fetch
})
afterEach(() => { Object.assign(globalThis, { fetch: saved.fetch }); (supabaseAdmin as any).from = saved.from; auth.signInWithPassword = saved.signIn; auth.getUser = saved.getUser; auth.refreshSession = saved.refresh; admin.mfa.listFactors = saved.list; admin.mfa.deleteFactor = saved.del })
afterAll(() => invalidateMfaCache())

describe('assurance level and the step-up rule', () => {
  test('reads aal from a token, and nothing from junk', () => {
    expect(tokenAal(aal1)).toBe('aal1'); expect(tokenAal(aal2)).toBe('aal2')
    expect(tokenAal('junk')).toBeNull(); expect(tokenAal(jwt({}))).toBeNull()
  })
  test('only a password-level token of a person with a verified factor must step up', async () => {
    expect(await mustStepUp('u1', aal1)).toBe(false)
    factors = [{ id: 'f1', status: 'verified', factor_type: 'totp' }]; invalidateMfaCache()
    expect(await mustStepUp('u1', aal1)).toBe(true)
    expect(await mustStepUp('u1', aal2)).toBe(false)
    expect(await mustStepUp('u1', jwt({}))).toBe(false)
  })
  test('an unfinished enrolment does not lock anyone out', async () => {
    factors = [{ id: 'f1', status: 'unverified', factor_type: 'totp' }]
    expect(await mustStepUp('u1', aal1)).toBe(false)
  })
  test('if Supabase cannot answer, the check fails closed', async () => {
    admin.mfa.listFactors = async () => ({ data: null, error: new Error('down') })
    await expect(mustStepUp('u1', aal1)).rejects.toThrow()
  })
})

describe('sign-in tickets', () => {
  const session = { access_token: aal1, refresh_token: 'r' }
  test('round trip, then expiry', async () => {
    const t = issueMfaTicket({ userId: 'u1', factorId: 'f1', session }, 1000)
    expect((await openMfaTicket(t, 2000))?.userId).toBe('u1')
    expect(await openMfaTicket(t, 1000 + MFA_TICKET_TTL_MS + 1)).toBeNull()
  })
  test('forged, empty and non-string tickets are refused', async () => {
    expect(await openMfaTicket('nonsense')).toBeNull(); expect(await openMfaTicket('')).toBeNull(); expect(await openMfaTicket(42)).toBeNull()
  })
  test('the ticket does not reveal the session', () => {
    expect(issueMfaTicket({ userId: 'u1', factorId: 'f1', session })).not.toContain('r-aal1')
  })
})

describe('recovery codes', () => {
  test('codes are random, well formed and hash the same however they are typed', () => {
    const codes = generateRecoveryCodes()
    expect(new Set(codes).size).toBe(10)
    for (const c of codes) expect(c).toMatch(/^[a-z2-9]{5}-[a-z2-9]{5}-[a-z2-9]{5}$/)
    expect(hashRecoveryCode(codes[0])).toBe(hashRecoveryCode(` ${codes[0].toUpperCase().replace(/-/g, ' ')} `))
    expect(normalizeRecoveryCode('AB-cd 12')).toBe('abcd12')
  })
  test('stores only hashes, and a code works once', async () => {
    const codes = await replaceRecoveryCodes('u1')
    expect(JSON.stringify(tables.mfa_recovery_codes)).not.toContain(codes[0])
    expect(await consumeRecoveryCode('u1', codes[0])).toBe(true)
    expect(await consumeRecoveryCode('u1', codes[0])).toBe(false)
    expect(await consumeRecoveryCode('u2', codes[1])).toBe(false)
    expect(await consumeRecoveryCode('u1', 'short')).toBe(false)
  })
})

describe('password step', () => {
  test('without two-factor the session is issued as before', async () => {
    const res = await call({ email: 'a@x.com', password: 'secret1' })
    const json = await res.json()
    expect(json.data.session.access_token).toBe(aal1)
    expect(res.headers.get('set-cookie') || '').toContain('fp_refresh_token=r-aal1')
  })
  test('with two-factor nothing is issued, only a ticket', async () => {
    factors = [{ id: 'f1', status: 'verified', factor_type: 'totp' }]
    const res = await call({ email: 'a@x.com', password: 'secret1' })
    const json = await res.json()
    expect(json.data.mfaRequired).toBe(true)
    expect(json.data.session).toBeUndefined()
    expect(JSON.stringify(json)).not.toContain(aal1)
    expect(res.headers.get('set-cookie') || '').not.toContain('fp_refresh_token=r')
  })
  test('a social or magic-link sign-in is held the same way', async () => {
    factors = [{ id: 'f1', status: 'verified', factor_type: 'totp' }]
    auth.refreshSession = async () => ({ data: { user: { id: 'u1' }, session: { access_token: aal1, refresh_token: 'r2' } }, error: null })
    const res = await call({ action: 'exchange-session', refreshToken: 'r1' })
    expect((await res.json()).data.mfaRequired).toBe(true)
    expect(res.headers.get('set-cookie') || '').not.toContain('fp_refresh_token=r2')
  })
  test('an old password-only cookie is refused on refresh once two-factor is on', async () => {
    factors = [{ id: 'f1', status: 'verified', factor_type: 'totp' }]
    auth.refreshSession = async () => ({ data: { user: { id: 'u1' }, session: { access_token: aal1, refresh_token: 'r2' } }, error: null })
    const req = new NextRequest('http://localhost/api/auth', { method: 'POST', headers: { 'content-type': 'application/json', cookie: 'fp_refresh_token=old' }, body: JSON.stringify({ action: 'refresh' }) })
    const res = await POST(req)
    expect(res.status).toBe(403)
    expect(res.headers.get('set-cookie') || '').toContain('fp_refresh_token=;')
  })
})

describe('second step', () => {
  const ticket = async () => {
    factors = [{ id: 'f1', status: 'verified', factor_type: 'totp' }]
    return (await (await call({ email: 'a@x.com', password: 'secret1' })).json()).data.ticket as string
  }
  test('a right code issues the upgraded session and cookie', async () => {
    const t = await ticket()
    const res = await call({ action: 'mfa-verify', ticket: t, code: '123 456' })
    expect(res.status).toBe(200)
    expect((await res.json()).data.session.access_token).toBe(aal2)
    expect(res.headers.get('set-cookie') || '').toContain('fp_refresh_token=r-aal2')
  })
  test('a wrong code issues nothing', async () => {
    const t = await ticket()
    const res = await call({ action: 'mfa-verify', ticket: t, code: '000000' })
    expect(res.status).toBe(403)
    expect(res.headers.get('set-cookie') || '').not.toContain('fp_refresh_token=r')
  })
  test('malformed codes and bad tickets are refused', async () => {
    const t = await ticket()
    expect((await call({ action: 'mfa-verify', ticket: t, code: 'abc' })).status).toBe(400)
    expect((await call({ action: 'mfa-verify', ticket: 'forged', code: '123456' })).status).toBe(403)
  })
  test('guessing is limited per person', async () => {
    const t = await ticket()
    const statuses: number[] = []
    for (let i = 0; i < 8; i++) statuses.push((await call({ action: 'mfa-verify', ticket: t, code: '000000' })).status)
    expect(statuses).toContain(429)
  })
  test('a recovery code signs in once, turns two-factor off and clears the other codes', async () => {
    const [code] = await replaceRecoveryCodes(uid)
    const t = await ticket()
    const res = await call({ action: 'mfa-recover', ticket: t, recoveryCode: code })
    expect(res.status).toBe(200)
    expect(deleted).toEqual(['f1'])
    expect(tables.mfa_recovery_codes).toHaveLength(0)
    expect(res.headers.get('set-cookie') || '').toContain('fp_refresh_token=r-aal1')
  })
  test('a wrong recovery code changes nothing', async () => {
    await replaceRecoveryCodes(uid)
    const t = await ticket()
    const res = await call({ action: 'mfa-recover', ticket: t, recoveryCode: 'aaaaa-bbbbb-ccccc' })
    expect(res.status).toBe(403)
    expect(deleted).toEqual([])
    expect(tables.mfa_recovery_codes).toHaveLength(10)
  })
})

void startSessionAuth
