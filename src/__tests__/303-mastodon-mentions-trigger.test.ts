import { afterEach, describe, expect, it } from 'bun:test'
import crypto from 'crypto'
import { EVENT_TRIGGER_PROVIDERS, validateEventTriggerConfig } from '@/services/event-triggers'
import { EVENT_TRIGGER_INTEGRATION_OPTIONS } from '@/lib/event-trigger-options'
import { INTEGRATION_EVENTS } from '@/services/event-triggers/types'
import { parseMastodonMentions, mastodonMentionsEventTriggerProvider } from '@/services/event-triggers/providers/mastodon'
import { setPublicHostFetchForTest } from '@/services/connectors/http-client'
import { loadIntegrationManifest } from '@/services/connector-sdk'
import mastodonConnector from '@/services/connectors/mastodon'
import type { ConnectorContext } from '@/services/connectors/types'

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const ctx = (accessToken = 'mastodon-token', baseUrl = 'https://mastodon.social') => ({
  auth: { type: 'oauth2', accessToken, baseUrl },
  env: {},
} as ConnectorContext)
const cursor = {
  sinceId: '100',
  startedAt: '2026-11-30T08:00:00.000Z',
  credentialFingerprint: crypto.createHash('sha256').update('https://mastodon.social\nmastodon-token').digest('hex'),
}

describe('Mastodon mentions event trigger', () => {
  afterEach(() => setPublicHostFetchForTest(null))

  it('registers Mastodon as a new-mention trigger and publishes its runtime manifest', () => {
    expect(EVENT_TRIGGER_PROVIDERS.mastodon).toBe(mastodonMentionsEventTriggerProvider)
    expect(INTEGRATION_EVENTS.mastodon).toBe('new_mention')
    expect(EVENT_TRIGGER_INTEGRATION_OPTIONS.some(option => option.id === 'mastodon' && option.event === 'new_mention')).toBe(true)
    expect(validateEventTriggerConfig('mastodon', {})).toEqual([])
    const manifest = loadIntegrationManifest('mastodon')
    expect(manifest?.triggers.some(trigger => trigger.key === 'new_mention')).toBe(true)
    expect(manifest?.operations.some(operation => operation.key === 'create_status')).toBe(true)
    expect(manifest?.operations.some(operation => operation.key === 'reply_to_status')).toBe(true)
  })

  it('normalizes mention notifications oldest first and strips HTML from the status content', () => {
    const pages = [[
      {
        id: '102', type: 'mention', created_at: '2026-11-30T08:02:00Z',
        account: { id: '7', username: 'ada', acct: 'ada@mastodon.social', display_name: 'Ada' },
        status: { id: '202', content: '<p>Hello &amp; welcome</p>', url: 'https://mastodon.social/@ada/202', in_reply_to_id: '150' },
      },
      {
        id: '101', type: 'mention', created_at: '2026-11-30T08:01:00Z',
        account: { id: '8', username: 'tunde', display_name: 'Tunde' },
        status: { id: '201', content: '<p>First message</p>', url: 'https://mastodon.social/@tunde/201' },
      },
      { id: '99', type: 'favourite', created_at: '2026-11-30T07:59:00Z', status: { id: '199', content: 'not a mention' } },
    ]]
    const result = parseMastodonMentions(pages, cursor)
    expect(result.events.map(event => event.id)).toEqual(['101', '102'])
    expect(result.events[0].payload).toMatchObject({
      platform: 'mastodon', kind: 'mention', sourceEventType: 'mention',
      senderId: '8', senderName: 'Tunde', text: 'First message', statusId: '201',
    })
    expect(result.events[1].payload).toMatchObject({
      username: 'ada', acct: 'ada@mastodon.social', text: 'Hello & welcome',
      inReplyToId: '150', url: 'https://mastodon.social/@ada/202',
    })
    expect(result.events[1].cursor).toMatchObject({ sinceId: '102' })
  })

  it('establishes a baseline without replaying old notifications', async () => {
    let requestedUrl = ''
    let authorization = ''
    setPublicHostFetchForTest(async (url, init) => {
      requestedUrl = url
      authorization = new Headers(init.headers).get('authorization') || ''
      return json([{ id: 'n-100', type: 'mention', created_at: '2026-11-30T07:59:00Z' }])
    })
    const result = await mastodonMentionsEventTriggerProvider.poll(ctx(), {}, null)
    const parsed = new URL(requestedUrl)
    expect(parsed.pathname).toBe('/api/v1/notifications')
    expect(parsed.searchParams.get('types[]')).toBe('mention')
    expect(parsed.searchParams.get('limit')).toBe('1')
    expect(authorization).toBe('Bearer mastodon-token')
    expect(result.events).toEqual([])
    expect(result.nextCursor).toMatchObject({ sinceId: 'n-100', credentialFingerprint: expect.any(String) })
    expect(JSON.stringify(result)).not.toContain('mastodon-token')
  })

  it('polls since_id and emits each new mention as a normalized event', async () => {
    let requestedUrl = ''
    setPublicHostFetchForTest(async url => {
      requestedUrl = url
      return json([
        {
          id: '102', type: 'mention', created_at: '2026-11-30T08:02:00Z',
          account: { id: '7', username: 'ada', display_name: 'Ada' },
          status: { id: '202', content: '<p>Second</p>', url: 'https://mastodon.social/@ada/202' },
        },
        {
          id: '101', type: 'mention', created_at: '2026-11-30T08:01:00Z',
          account: { id: '8', username: 'tunde', display_name: 'Tunde' },
          status: { id: '201', content: '<p>First</p>', url: 'https://mastodon.social/@tunde/201' },
        },
      ])
    })
    const result = await mastodonMentionsEventTriggerProvider.poll(ctx(), {}, cursor)
    expect(new URL(requestedUrl).searchParams.get('since_id')).toBe('100')
    expect(result.events.map(event => event.id)).toEqual(['101', '102'])
    expect(result.events[0].payload.text).toBe('First')
    expect(result.nextCursor).toMatchObject({ sinceId: '102' })
  })

  it('reports missing notification permission and rejects unsafe instance URLs', async () => {
    setPublicHostFetchForTest(async () => json({ error: 'insufficient_scope' }, 403))
    await expect(mastodonMentionsEventTriggerProvider.poll(ctx(), {}, null)).rejects.toThrow('read:notifications')
    await expect(mastodonMentionsEventTriggerProvider.poll(ctx('mastodon-token', 'http://mastodon.social'), {}, null)).rejects.toThrow('HTTPS origin')
  })

  it('replies to a Mastodon status using the correct API payload', async () => {
    let requestedUrl = ''
    let requestInit: RequestInit | undefined
    setPublicHostFetchForTest(async (url, init) => {
      requestedUrl = url
      requestInit = init
      return json({ id: 'reply-300', content: '<p>Thanks</p>' }, 201)
    })
    const result = await mastodonConnector.operations.reply_to_status.execute(ctx(), {
      status_id: 'status-200',
      text: 'Thanks for mentioning us',
      visibility: 'unlisted',
    })
    expect(requestedUrl).toBe('https://mastodon.social/api/v1/statuses')
    expect(requestInit?.method).toBe('POST')
    expect(JSON.parse(String(requestInit?.body))).toEqual({
      status: 'Thanks for mentioning us',
      in_reply_to_id: 'status-200',
      visibility: 'unlisted',
    })
    expect(new Headers(requestInit?.headers).get('authorization')).toBe('Bearer mastodon-token')
    expect(result.error).toBeUndefined()
  })

  it('requires an access token', async () => {
    await expect(mastodonMentionsEventTriggerProvider.poll(ctx(''), {}, null)).rejects.toThrow('no access token')
  })
})
