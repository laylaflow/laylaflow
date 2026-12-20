import { afterEach, describe, expect, it } from 'bun:test'
import wufooConnector from '@/services/connectors/wufoo'
import zoomConnector from '@/services/connectors/zoom'
import type { ConnectorContext } from '@/services/connectors/types'

const realFetch = globalThis.fetch
afterEach(() => { globalThis.fetch = realFetch })
const ctx = (auth: Record<string, unknown>) => ({ auth: { type: 'api_key', accessToken: '', apiKey: '', botToken: '', username: '', password: '', ...auth }, env: {} }) as unknown as ConnectorContext

describe('Wufoo connector', () => {
  it('calls the account\'s own subdomain with HTTP Basic (key as username)', async () => {
    const seen: { url: string; auth: string }[] = []
    globalThis.fetch = (async (url: unknown, init?: RequestInit) => { seen.push({ url: String(url), auth: new Headers(init?.headers).get('authorization') || '' }); return new Response('{"Forms":[]}', { headers: { 'content-type': 'application/json' } }) }) as unknown as typeof fetch
    const result = await wufooConnector.operations.list_forms.execute(ctx({ apiKey: 'KEY1', subdomain: 'Acme.wufoo.com' }), {})
    expect(result.error).toBeUndefined()
    expect(seen[0].url).toBe('https://acme.wufoo.com/api/v3/forms.json')
    expect(seen[0].auth).toBe(`Basic ${Buffer.from('KEY1:footastic').toString('base64')}`)
  })
  it('asks for the subdomain instead of calling a broken address', async () => {
    let called = false
    globalThis.fetch = (async () => { called = true; return new Response('{}') }) as unknown as typeof fetch
    const result = await wufooConnector.operations.list_entries.execute(ctx({ apiKey: 'KEY1' }), { form_id: 'abc' })
    expect(result.error).toContain('subdomain')
    expect(called).toBe(false)
  })
  it('rejects a subdomain that is not a plain host label', async () => {
    const result = await wufooConnector.operations.list_forms.execute(ctx({ apiKey: 'K', subdomain: 'evil.com/x?' }), {})
    expect(result.error).toContain('subdomain')
  })
})

describe('Zoom connector without a "me" user', () => {
  it('asks for a user id instead of calling /users/me', async () => {
    const urls: string[] = []
    globalThis.fetch = (async (url: unknown) => { urls.push(String(url)); return new Response('{"access_token":"t"}', { headers: { 'content-type': 'application/json' } }) }) as unknown as typeof fetch
    const result = await zoomConnector.operations.list_recordings.execute(ctx({ accountId: 'a', clientId: 'c', clientSecret: 's' }), {})
    expect(result.error).toContain('user_id')
    expect(urls.some(u => u.includes('/users/me'))).toBe(false)
  })
})
