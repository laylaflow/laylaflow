import { afterEach, describe, expect, it } from 'bun:test'
import { EVENT_TRIGGER_PROVIDERS, validateEventTriggerConfig } from '@/services/event-triggers'
import { EVENT_TRIGGER_INTEGRATION_OPTIONS } from '@/lib/event-trigger-options'
import { INTEGRATION_EVENTS } from '@/services/event-triggers/types'
import { parseXMentionsResponse, xMentionsEventTriggerProvider } from '@/services/event-triggers/providers/x'
import xConnector from '@/services/connectors/x'
import { loadIntegrationManifest } from '@/services/connector-sdk'
import type { ConnectorContext } from '@/services/connectors/types'

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const ctx = (accessToken = 'x-user-token') => ({ auth: { type: 'oauth2', accessToken }, env: {} } as ConnectorContext)

describe('X mentions event trigger', () => {
  const originalFetch = globalThis.fetch
  afterEach(() => { globalThis.fetch = originalFetch })

  it('registers X as a supported new-mention trigger', () => {
    expect(EVENT_TRIGGER_PROVIDERS.x).toBe(xMentionsEventTriggerProvider)
    expect(INTEGRATION_EVENTS.x).toBe('new_mention')
    expect(EVENT_TRIGGER_INTEGRATION_OPTIONS.some(option => option.id === 'x' && option.event === 'new_mention')).toBe(true)
    expect(validateEventTriggerConfig('x', {})).toEqual([])
    const manifest = loadIntegrationManifest('x')
    expect(manifest?.operations.some(operation => operation.key === 'reply_to_tweet')).toBe(true)
    expect(manifest?.triggers.some(trigger => trigger.key === 'new_mention')).toBe(true)
  })

  it('parses mentions oldest first, keeps author names, and advances one event at a time', () => {
    const cursor = { userId: '99', sinceId: '100', startedAt: '2026-11-30T08:00:00.000Z' }
    const { events } = parseXMentionsResponse([{
      data: [
        { id: '102', text: 'Second', author_id: '7', created_at: '2026-11-30T08:02:00Z', conversation_id: '90' },
        { id: '101', text: 'First', author_id: '8', created_at: '2026-11-30T08:01:00Z', conversation_id: '90' },
        { id: '100', text: 'Old', author_id: '8', created_at: '2026-11-30T08:00:00Z' },
      ],
      includes: { users: [{ id: '7', username: 'ada' }, { id: '8', username: 'tunde' }] },
    }], cursor)
    expect(events.map(event => event.id)).toEqual(['101', '102'])
    expect(events[0].payload).toMatchObject({ text: 'First', authorId: '8', username: 'tunde', conversationId: '90', url: 'https://x.com/i/status/101' })
    expect(events[0].cursor).toMatchObject({ sinceId: '101' })
    expect(events[1].cursor).toMatchObject({ sinceId: '102' })
  })

  it('baselines at the latest mention and does not replay old posts', async () => {
    const urls: string[] = []
    const headers: Headers[] = []
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      urls.push(String(input))
      headers.push(new Headers(init?.headers))
      if (String(input).includes('/users/me')) return json({ data: { id: '99' } })
      return json({ data: [{ id: '120', text: 'Existing mention' }], meta: { newest_id: '120' } })
    }) as unknown as typeof fetch
    const result = await xMentionsEventTriggerProvider.poll(ctx(), {}, null)
    expect(result.events).toEqual([])
    expect(result.nextCursor).toMatchObject({ userId: '99', sinceId: '120' })
    expect(urls).toHaveLength(2)
    expect(urls.every(url => !url.includes('x-user-token'))).toBe(true)
    expect(headers.every(header => header.get('authorization') === 'Bearer x-user-token')).toBe(true)
  })

  it('polls since the cursor and emits new mentions in chronological order', async () => {
    const urls: string[] = []
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input)
      urls.push(url)
      if (url.includes('/users/me')) return json({ data: { id: '99' } })
      return json({
        data: [
          { id: '202', text: 'Second', author_id: '7', created_at: '2026-11-30T08:02:00Z' },
          { id: '201', text: 'First', author_id: '7', created_at: '2026-11-30T08:01:00Z' },
        ],
        includes: { users: [{ id: '7', username: 'ada' }] },
        meta: { newest_id: '202', result_count: 2 },
      })
    }) as unknown as typeof fetch
    const cursor = { userId: '99', sinceId: '200', startedAt: '2026-11-30T08:00:00.000Z' }
    const result = await xMentionsEventTriggerProvider.poll(ctx(), {}, cursor)
    expect(urls[1]).toContain('since_id=200')
    expect(result.events.map(event => event.id)).toEqual(['201', '202'])
    expect(result.events[0].payload.username).toBe('ada')
    expect(result.nextCursor).toMatchObject({ sinceId: '202' })
    expect(JSON.stringify(result)).not.toContain('x-user-token')
  })

  it('fails clearly when the X credential has no user access token', async () => {
    await expect(xMentionsEventTriggerProvider.poll(ctx(''), {}, null)).rejects.toThrow('no access token')
  })
})

describe('X reply action', () => {
  const originalFetch = globalThis.fetch
  afterEach(() => { globalThis.fetch = originalFetch })

  it('sends the official v2 reply payload to the correct endpoint', async () => {
    let url = ''
    let init: RequestInit | undefined
    globalThis.fetch = (async (input: RequestInfo | URL, options?: RequestInit) => {
      url = String(input)
      init = options
      return json({ data: { id: '300', text: 'Thanks for reaching out' } }, 201)
    }) as unknown as typeof fetch
    const result = await xConnector.operations.reply_to_tweet.execute(ctx(), { tweet_id: '200', text: 'Thanks for reaching out' })
    expect(url).toBe('https://api.x.com/2/tweets')
    expect(init?.method).toBe('POST')
    expect(JSON.parse(String(init?.body))).toEqual({ text: 'Thanks for reaching out', reply: { in_reply_to_tweet_id: '200' } })
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer x-user-token')
    expect(result.error).toBeUndefined()
  })

  it('rejects malformed tweet IDs before making a network request', async () => {
    let called = false
    globalThis.fetch = (async () => { called = true; return json({}) }) as unknown as typeof fetch
    const result = await xConnector.operations.reply_to_tweet.execute(ctx(), { tweet_id: 'not-an-id', text: 'Hi' })
    expect(result.error).toContain('numeric X post ID')
    expect(called).toBe(false)
  })
})
