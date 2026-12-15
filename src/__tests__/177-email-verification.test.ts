import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import { NextRequest } from 'next/server'
import { supabase, setAuthClientFactoryForTest } from '@/lib/db'
// Sign-in calls use a per-request client in production; here they go to the stubbed shared one.
beforeAll(() => setAuthClientFactoryForTest(() => supabase))
afterAll(() => setAuthClientFactoryForTest(null))
import { POST } from '@/app/api/auth/route'

const auth = supabase.auth as unknown as Record<string, unknown>
const saved = { resend: auth.resend, signUp: auth.signUp }
afterEach(() => { auth.resend = saved.resend; auth.signUp = saved.signUp; delete process.env.NEXT_PUBLIC_APP_URL })

let n = 100
const call = (body: unknown) => POST(new NextRequest('http://localhost/api/auth', {
  method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': `203.0.113.${(++n % 250) + 1}` }, body: JSON.stringify(body),
}))

describe('resend-verification', () => {
  test('asks Supabase to resend a signup email that lands on the callback page', async () => {
    process.env.NEXT_PUBLIC_APP_URL = 'https://app.example'
    const sent: unknown[] = []
    auth.resend = async (arg: unknown) => { sent.push(arg); return { error: null } }
    const res = await call({ action: 'resend-verification', email: 'a@x.com' })
    expect(res.status).toBe(200)
    expect(sent[0]).toEqual({ type: 'signup', email: 'a@x.com', options: { emailRedirectTo: 'https://app.example/auth/callback' } })
  })
  test('gives the same answer when Supabase refuses, so addresses cannot be probed', async () => {
    auth.resend = async () => ({ error: { message: 'User not found' } })
    const ok = await call({ action: 'resend-verification', email: 'nobody@x.com' })
    auth.resend = async () => { throw new Error('boom') }
    const thrown = await call({ action: 'resend-verification', email: 'nobody@x.com' })
    expect(ok.status).toBe(200); expect(thrown.status).toBe(200)
    expect(await ok.json()).toEqual(await thrown.json())
  })
  test('rejects a bad address', async () => {
    expect((await call({ action: 'resend-verification', email: 'nope' })).status).toBe(400)
  })
})

describe('sign-up confirmation link', () => {
  test('sends the confirmation email back to the callback page', async () => {
    process.env.NEXT_PUBLIC_APP_URL = 'https://app.example'
    let seen: { options?: { emailRedirectTo?: string } } = {}
    auth.signUp = async (arg: typeof seen) => { seen = arg; return { data: { user: { id: 'u' }, session: null }, error: null } }
    const res = await call({ action: 'register', email: 'a@x.com', password: 'Quartz-Ember-7412', orgName: 'Org' })
    expect(res.status).toBe(200)
    expect(seen.options?.emailRedirectTo).toBe('https://app.example/auth/callback')
  })
})
