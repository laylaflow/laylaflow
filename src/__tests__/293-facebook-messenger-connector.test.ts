import { afterEach, describe, expect, it } from 'bun:test'
import messenger from '@/services/connectors/facebook-messenger'
import { listConnectors } from '@/services/connectors/registry'
import { loadIntegrationManifest } from '@/services/connector-sdk'
import { META_OAUTH_KEYS, META_SCOPES } from '@/services/meta-oauth'
import type { ConnectorContext } from '@/services/connectors/types'

const ctx = (auth: Record<string, unknown> = { accessToken: 'page-token' }): ConnectorContext => ({ auth: auth as ConnectorContext['auth'], env: {} })

describe('Facebook Messenger connector', () => {
  const originalFetch = globalThis.fetch
  afterEach(() => { globalThis.fetch = originalFetch })

  it('is registered, in the catalog, and connectable with Facebook sign-in', () => {
    expect(listConnectors().some(c => c.key === 'facebook_messenger')).toBe(true)
    expect(Object.keys(messenger.operations)).toEqual(['send_message', 'get_profile', 'mark_seen', 'send_typing'])
    const manifest = loadIntegrationManifest('facebook_messenger')
    expect(manifest?.category).toBe('messaging')
    expect(manifest?.operations.every(o => o.runtimeAvailable === true)).toBe(true)
    expect(META_OAUTH_KEYS).toContain('facebook_messenger')
    expect(META_SCOPES.facebook_messenger).toContain('pages_messaging')
  })

  it('sends a reply as JSON with the token in the header, not the URL', async () => {
    let url = ''; let init: RequestInit | undefined
    globalThis.fetch = (async (input: RequestInfo | URL, i?: RequestInit) => { url = String(input); init = i; return new Response(JSON.stringify({ recipient_id: '1234567', message_id: 'm_1' }), { status: 200, headers: { 'content-type': 'application/json' } }) }) as unknown as typeof fetch
    const r = await messenger.operations.send_message.execute(ctx(), { recipient_id: '1234567', text: 'Hello' })
    expect(url).toContain('/me/messages')
    expect(url).not.toContain('page-token')
    expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer page-token')
    expect(JSON.parse(String(init?.body))).toEqual({ recipient: { id: '1234567' }, messaging_type: 'RESPONSE', message: { text: 'Hello' } })
    expect(r.data).toEqual({ recipient_id: '1234567', message_id: 'm_1' })
  })

  it('rejects bad input before calling Facebook', async () => {
    let called = false
    globalThis.fetch = (async () => { called = true; return new Response('{}') }) as unknown as typeof fetch
    expect((await messenger.operations.send_message.execute(ctx(), { recipient_id: 'abc', text: 'x' })).code).toBe('INVALID_INPUT')
    expect((await messenger.operations.send_message.execute(ctx(), { recipient_id: '1234567', text: '' })).code).toBe('INVALID_INPUT')
    expect((await messenger.operations.send_message.execute(ctx(), { recipient_id: '1234567', text: 'x'.repeat(2001) })).code).toBe('INVALID_INPUT')
    expect((await messenger.operations.send_message.execute(ctx({}), { recipient_id: '1234567', text: 'x' })).code).toBe('AUTH_MISSING')
    expect(called).toBe(false)
  })

  it('surfaces the provider error and probes /me', async () => {
    globalThis.fetch = (async () => new Response(JSON.stringify({ error: { message: 'Outside the allowed window' } }), { status: 400, headers: { 'content-type': 'application/json' } })) as unknown as typeof fetch
    expect((await messenger.operations.send_message.execute(ctx(), { recipient_id: '1234567', text: 'x' })).error).toBe('Outside the allowed window')
    globalThis.fetch = (async () => new Response(JSON.stringify({ id: '99', name: 'Shop' }), { status: 200, headers: { 'content-type': 'application/json' } })) as unknown as typeof fetch
    expect(await messenger.testConnection!(ctx())).toBe(true)
  })
})
