import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { NextRequest } from 'next/server'
import { POST } from '@/app/api/auth/route'
import { setAuthClientFactoryForTest } from '@/lib/db'
import { REFRESH_COOKIE } from '@/lib/auth-session'

// Two people refreshing at the same moment must each get their OWN session. With one shared auth
// client, auth-js hands the second caller the first caller's in-flight result.

const realFetch = globalThis.fetch

beforeEach(() => {
  setAuthClientFactoryForTest(null) // the real per-request factory is what is under test
  globalThis.fetch = (async (url: RequestInfo | URL, init?: RequestInit) => {
    if (!String(url).includes('/auth/v1/token')) return Response.json({}, { status: 404 })
    const { refresh_token: token } = JSON.parse(String(init?.body)) as { refresh_token: string }
    await new Promise(resolve => setTimeout(resolve, 50)) // keep both refreshes in flight together
    const person = token.replace('refresh-', '')
    return Response.json({
      access_token: `access-${person}`, refresh_token: `next-${person}`, expires_in: 3600, token_type: 'bearer',
      user: { id: person, aud: 'authenticated' },
    })
  }) as typeof fetch
})

afterEach(() => { globalThis.fetch = realFetch })

const refresh = async (person: string) => {
  const response = await POST(new NextRequest('https://app.example.test/api/auth', {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: `${REFRESH_COOKIE}=refresh-${person}` },
    body: JSON.stringify({ action: 'refresh' }),
  }))
  const body = await response.json() as { data: { user: { id: string }; session: { access_token: string } } }
  return { user: body.data.user.id, access: body.data.session.access_token, cookie: response.cookies.get(REFRESH_COOKIE)?.value }
}

describe('auth session isolation', () => {
  test('simultaneous refreshes return each caller their own session', async () => {
    const [alice, bob] = await Promise.all([refresh('alice'), refresh('bob')])
    expect(alice).toEqual({ user: 'alice', access: 'access-alice', cookie: 'next-alice' })
    expect(bob).toEqual({ user: 'bob', access: 'access-bob', cookie: 'next-bob' })
  })
})
