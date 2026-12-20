// Leaked-password protection (services/leaked-password.ts): the Pwned Passwords k-anonymity check
// behind every NEW-password path — sign-up, password reset and password change.
//
// The guarantees under test here:
//  - Only the first five characters of the password's SHA-1 hash ever leave the process, as part of
//    a GET URL; the password and its full hash are never sent.
//  - A corpus hit rejects the password with a clear, user-facing message before any account is
//    touched; local policy problems are rejected first without contacting the corpus at all.
//  - The check fails OPEN: an unreachable or broken corpus never blocks a registration, a reset or
//    a password change.
//  - `LEAKED_PASSWORD_CHECK=0` turns the check off entirely (the suite-wide default from
//    test-setup.ts); route tests re-enable it explicitly and stub fetch.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { NextRequest } from 'next/server'
import { supabase, supabaseAdmin, setAuthClientFactoryForTest } from '@/lib/db'
import { POST } from '@/app/api/auth/route'
import {
  checkPasswordNotBreached,
  leakedPasswordCheckEnabled,
  parsePwnedRangeResponse,
  passwordBreachMessage,
  pwnedRangeParts,
} from '@/services/leaked-password'

// The well-known SHA-1 of "password" fixes the exact bytes the corpus exchange uses.
const KNOWN_PASSWORD = 'password'
const KNOWN_HASH = '5BAA61E4C9B93F3F0682250B6CF8331B7EE68FD8'
const KNOWN_PREFIX = KNOWN_HASH.slice(0, 5)
const KNOWN_SUFFIX = KNOWN_HASH.slice(5)

// A locally-strong password used to reach the corpus check in the route tests.
const STRONG_BREACHED = 'CorrectHorse9Battery!'
const { suffix: STRONG_SUFFIX } = pwnedRangeParts(STRONG_BREACHED)

const rangeResponse = (suffix: string, count: number) => `${suffix}:${count}\npadding:${'A'.repeat(35)}:7\n`

describe('what may leave the process', () => {
  test('the password hashes to the documented SHA-1 and splits into a sent prefix and a kept suffix', () => {
    expect(pwnedRangeParts(KNOWN_PASSWORD).prefix).toBe(KNOWN_PREFIX)
    expect(pwnedRangeParts(KNOWN_PASSWORD).suffix).toBe(KNOWN_SUFFIX)
    expect(KNOWN_PREFIX).toHaveLength(5)
    expect(KNOWN_SUFFIX).toHaveLength(35)
  })
  test('a different password splits differently', () => {
    const parts = pwnedRangeParts(STRONG_BREACHED)
    expect(parts.prefix).not.toBe(KNOWN_PREFIX)
    expect(parts.prefix).toHaveLength(5)
  })
})

describe('parsing the corpus response', () => {
  test('a plain hit returns its count', () => {
    expect(parsePwnedRangeResponse(`${KNOWN_SUFFIX}:3733497`, KNOWN_SUFFIX)).toBe(3733497)
  })
  test('an absent suffix returns null', () => {
    expect(parsePwnedRangeResponse('00000000000000000000000000000000001:5', KNOWN_SUFFIX)).toBeNull()
  })
  test('padding rows, empty lines and malformed lines are ignored', () => {
    const body = ['', `padding:${'B'.repeat(35)}:7`, 'not-a-line', `${KNOWN_SUFFIX}:12`, '', `${KNOWN_SUFFIX.slice(0, 20)}:9`].join('\n')
    expect(parsePwnedRangeResponse(body, KNOWN_SUFFIX)).toBe(12)
  })
  test('a lowercase variant still matches, negative and non-numeric counts do not', () => {
    expect(parsePwnedRangeResponse(`${KNOWN_SUFFIX.toLowerCase()}:3`, KNOWN_SUFFIX)).toBe(3)
    expect(parsePwnedRangeResponse(`${KNOWN_SUFFIX}:-2`, KNOWN_SUFFIX)).toBeNull()
    expect(parsePwnedRangeResponse(`${KNOWN_SUFFIX}:many`, KNOWN_SUFFIX)).toBeNull()
  })
  test('an empty body yields null', () => {
    expect(parsePwnedRangeResponse('', KNOWN_SUFFIX)).toBeNull()
  })
})

describe('the corpus exchange', () => {
  test('a hit marks the password breached, with the request carrying only the five-character prefix', async () => {
    const requests: Array<{ url: string; init?: RequestInit }> = []
    const result = await checkPasswordNotBreached(KNOWN_PASSWORD, {
      fetchFn: (async (input: RequestInfo | URL, init?: RequestInit) => {
        requests.push({ url: String(input), init })
        return new Response(rangeResponse(KNOWN_SUFFIX, 1), { status: 200 })
      }) ,
    })
    expect(result).toEqual({ breached: true, checked: true })
    expect(requests).toHaveLength(1)
    expect(requests[0].url).toBe(`https://api.pwnedpasswords.com/range/${KNOWN_PREFIX}`)
    expect(requests[0].init?.method ?? 'GET').toBe('GET')
    expect(requests[0].init?.body).toBeUndefined()
    expect(new Headers(requests[0].init?.headers).get('add-padding')).toBe('true')
  })
  test('a clean corpus answer leaves the password allowed', async () => {
    const result = await checkPasswordNotBreached('another password', {
      fetchFn: (async () => new Response('00000000000000000000000000000000000:1', { status: 200 })),
    })
    expect(result).toEqual({ breached: false, checked: true })
  })
  test('a non-2xx answer is accepted unchecked', async () => {
    const result = await checkPasswordNotBreached(KNOWN_PASSWORD, {
      fetchFn: (async () => new Response('nope', { status: 503 })),
    })
    expect(result).toEqual({ breached: false, checked: false })
  })
  test('a corpus outage is accepted unchecked', async () => {
    const result = await checkPasswordNotBreached(KNOWN_PASSWORD, {
      fetchFn: (async () => { throw new Error('connection refused') }),
    })
    expect(result).toEqual({ breached: false, checked: false })
  })
})

describe('the route helper', () => {
  test('a breached password produces the user-facing rejection', async () => {
    const message = await passwordBreachMessage(KNOWN_PASSWORD, {
      fetchFn: (async () => new Response(rangeResponse(KNOWN_SUFFIX, 40000000), { status: 200 })),
    })
    expect(message).toContain('data breaches')
  })
  test('an unreachable corpus never rejects the password', async () => {
    const message = await passwordBreachMessage(KNOWN_PASSWORD, {
      fetchFn: (async () => { throw new Error('down') }),
    })
    expect(message).toBeNull()
  })
  test('the off switch skips the corpus entirely', async () => {
    const previous = process.env.LEAKED_PASSWORD_CHECK
    process.env.LEAKED_PASSWORD_CHECK = '0'
    try {
      let called = 0
      const message = await passwordBreachMessage(KNOWN_PASSWORD, {
        fetchFn: (async () => { called += 1; return new Response(rangeResponse(KNOWN_SUFFIX, 1), { status: 200 }) }),
      })
      expect(message).toBeNull()
      expect(called).toBe(0)
      expect(leakedPasswordCheckEnabled()).toBe(false)
    } finally {
      process.env.LEAKED_PASSWORD_CHECK = previous
    }
  })
})

// ── Route integration ─────────────────────────────────────────────────────────────────────────
// Same stubbing approach as 175-auth-reset-exchange: the auth route runs for real against a
// stubbed Supabase client, and fetch is stubbed so the corpus is a fixed, offline answer.
const auth = supabase.auth as unknown as Record<string, unknown>
const admin = (supabaseAdmin.auth as unknown as { admin: Record<string, unknown> }).admin
let signUpCalls = 0
let updatedPasswords = 0
let fetchCalls: Array<string> = []
const realFetch = globalThis.fetch

let n = 0
const call = (body: unknown) => POST(new NextRequest('http://localhost/api/auth', {
  method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': `198.51.100.${(++n % 250) + 1}` }, body: JSON.stringify(body),
}))

const saved = {
  from: (supabaseAdmin as unknown as { from: unknown }).from,
  getUser: auth.getUser,
  signUp: auth.signUp,
  updateUserById: admin.updateUserById,
  signOut: admin.signOut,
}

const withCorpusAnswer = (body: string, status = 200) => {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    fetchCalls.push(String(input))
    return new Response(body, { status })
  }) as typeof fetch
}
const withCorpusOutage = () => {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    fetchCalls.push(String(input))
    throw new Error('corpus unreachable')
  }) as unknown as typeof fetch
}

const jwt = (method: string) => `h.${Buffer.from(JSON.stringify({ amr: [{ method }] })).toString('base64url')}.s`

beforeAll(() => {
  setAuthClientFactoryForTest(() => supabase)
  process.env.LEAKED_PASSWORD_CHECK = '1'
})
afterAll(() => {
  setAuthClientFactoryForTest(null)
  process.env.LEAKED_PASSWORD_CHECK = '0'
  globalThis.fetch = realFetch
  auth.getUser = saved.getUser
  auth.signUp = saved.signUp
  admin.updateUserById = saved.updateUserById
  admin.signOut = saved.signOut
  ;(supabaseAdmin as unknown as { from: unknown }).from = saved.from
})

describe('sign-up against the corpus', () => {
  beforeEach(() => {
    signUpCalls = 0; fetchCalls = []
    auth.signUp = (async () => { signUpCalls += 1; return { data: { user: { id: 'u1' }, session: null }, error: null } }) as unknown
  })

  test('a corpus hit rejects the password before any account exists', async () => {
    withCorpusAnswer(rangeResponse(STRONG_SUFFIX, 42))
    const res = await call({ action: 'register', email: 'new-user@example.com', password: STRONG_BREACHED, orgName: 'Acme' })
    expect(res.status).toBe(400)
    expect(JSON.stringify(await res.json())).toContain('data breaches')
    expect(fetchCalls).toHaveLength(1)
    expect(fetchCalls[0].endsWith(pwnedRangeParts(STRONG_BREACHED).prefix)).toBe(true)
    expect(signUpCalls).toBe(0)
  })

  test('a clean answer lets the registration proceed', async () => {
    withCorpusAnswer('00000000000000000000000000000000000:1')
    const res = await call({ action: 'register', email: 'new-user@example.com', password: STRONG_BREACHED, orgName: 'Acme' })
    expect(JSON.stringify(await res.json())).not.toContain('data breaches')
    expect(signUpCalls).toBe(1)
  })

  test('a corpus outage never blocks the registration', async () => {
    withCorpusOutage()
    const res = await call({ action: 'register', email: 'new-user@example.com', password: STRONG_BREACHED, orgName: 'Acme' })
    expect(JSON.stringify(await res.json())).not.toContain('data breaches')
    expect(signUpCalls).toBe(1)
  })

  test('a local policy failure is decided without contacting the corpus', async () => {
    withCorpusAnswer(rangeResponse(STRONG_SUFFIX, 42))
    const res = await call({ action: 'register', email: 'new-user@example.com', password: 'short', orgName: 'Acme' })
    expect(res.status).toBe(400)
    expect(fetchCalls).toHaveLength(0)
    expect(signUpCalls).toBe(0)
  })
})

describe('password reset against the corpus', () => {
  beforeEach(() => {
    fetchCalls = []; updatedPasswords = 0
    auth.getUser = (async () => ({ data: { user: { id: 'u1' } }, error: null })) as unknown
    admin.updateUserById = (async () => { updatedPasswords += 1; return { error: null } }) as unknown
    admin.signOut = (async () => ({ error: null })) as unknown
    ;(supabaseAdmin as unknown as { from: (table: string) => unknown }).from = (table: string) => table === 'auth_session_revocations'
      ? {
          upsert: async () => ({ error: null }),
          update: () => ({ eq: () => ({ select: () => ({ maybeSingle: async () => ({ data: { revocation_key: 'user:u1' }, error: null }) }) }) }),
          delete: () => ({ lt: async () => ({ error: null }), eq: async () => ({ error: null }) }),
        }
      : saved.from as unknown
  })

  test('a corpus hit stops the reset before the password is stored', async () => {
    withCorpusAnswer(rangeResponse(STRONG_SUFFIX, 9))
    const res = await call({ action: 'reset-password', accessToken: jwt('recovery'), newPassword: STRONG_BREACHED })
    expect(res.status).toBe(400)
    expect(JSON.stringify(await res.json())).toContain('data breaches')
    expect(updatedPasswords).toBe(0)
  })

  test('a corpus outage lets the reset continue to the provider', async () => {
    withCorpusOutage()
    const res = await call({ action: 'reset-password', accessToken: jwt('recovery'), newPassword: STRONG_BREACHED })
    expect(JSON.stringify(await res.json())).not.toContain('data breaches')
    expect(updatedPasswords).toBe(1)
  })

  test('a local policy failure is decided without contacting the corpus', async () => {
    withCorpusAnswer(rangeResponse(STRONG_SUFFIX, 9))
    const res = await call({ action: 'reset-password', accessToken: jwt('recovery'), newPassword: 'short' })
    expect(res.status).toBe(400)
    expect(fetchCalls).toHaveLength(0)
  })
})

describe('wiring', () => {
  const authRoute = readFileSync(new URL('../app/api/auth/route.ts', import.meta.url), 'utf8')
  const passwordRoute = readFileSync(new URL('../app/api/v1/auth/password/route.ts', import.meta.url), 'utf8')
  const testSetup = readFileSync(new URL('./test-setup.ts', import.meta.url), 'utf8')
  const passwordPolicy = readFileSync(new URL('../lib/password-policy.ts', import.meta.url), 'utf8')

  test('registration checks the corpus before the account is created', () => {
    expect(authRoute).toContain('passwordBreachMessage(parsed.data.password)')
    expect(authRoute.indexOf('passwordBreachMessage(parsed.data.password)')).toBeLessThan(authRoute.indexOf('await signUp('))
  })
  test('the reset path checks the corpus before the provider stores the password', () => {
    expect(authRoute).toContain('passwordBreachMessage(password.data)')
    expect(authRoute.indexOf('passwordBreachMessage(password.data)')).toBeLessThan(authRoute.indexOf('auth.admin.updateUserById'))
  })
  test('the settings password change checks the corpus before anything else happens', () => {
    expect(passwordRoute).toContain('passwordBreachMessage(newPassword)')
    expect(passwordRoute.indexOf('passwordBreachMessage(newPassword)')).toBeLessThan(passwordRoute.indexOf('await getUserProfile(ctx.userId)'))
  })
  test('the suite never reaches the corpus, and the off switch is the documented default-off path', () => {
    expect(testSetup).toContain("process.env.LEAKED_PASSWORD_CHECK = '0'")
  })
  test('the local policy file points at the corpus check instead of disclaiming it', () => {
    expect(passwordPolicy).toContain('services/leaked-password.ts')
    expect(passwordPolicy).not.toContain('It is not the HaveIBeenPwned')
  })
})
