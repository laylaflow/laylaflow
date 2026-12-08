import { afterEach, describe, expect, it } from 'bun:test'
import crypto from 'crypto'
import { EVENT_TRIGGER_PROVIDERS, validateEventTriggerConfig } from '@/services/event-triggers'
import { INTEGRATION_EVENTS } from '@/services/event-triggers/types'
import { EVENT_TRIGGER_INTEGRATION_OPTIONS } from '@/lib/event-trigger-options'
import { selectNewWordPressComments, wordpressEventTriggerProvider } from '@/services/event-triggers/providers/wordpress'
import { setPublicHostFetchForTest } from '@/services/connectors/http-client'
import { loadIntegrationManifest } from '@/services/connector-sdk'
import type { ConnectorContext } from '@/services/connectors/types'

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const fingerprint = crypto.createHash('sha256').update('https://example.com\neditor').digest('hex')
const cursor = { lastId: 10, credentialFingerprint: fingerprint }
const ctx = { auth: { type: 'basic_auth', baseUrl: 'https://example.com', username: 'editor', password: 'abcd efgh' }, env: {} } as unknown as ConnectorContext
const comment = (id: number, author = 0, extra: Record<string, unknown> = {}) => ({
  id, post: 5, parent: 0, author, author_name: 'Ada', date_gmt: '2026-11-30T08:00:00', link: `https://example.com/p/#comment-${id}`,
  status: 'approved', content: { rendered: '<p>Hello &amp; welcome</p>' }, ...extra,
})

describe('WordPress new comment trigger', () => {
  afterEach(() => setPublicHostFetchForTest(null))

  it('is registered, offered in the picker and published in the manifest', () => {
    expect(EVENT_TRIGGER_PROVIDERS.wordpress).toBe(wordpressEventTriggerProvider)
    expect(INTEGRATION_EVENTS.wordpress).toBe('new_comment')
    expect(EVENT_TRIGGER_INTEGRATION_OPTIONS.some(o => o.id === 'wordpress' && o.event === 'new_comment')).toBe(true)
    expect(validateEventTriggerConfig('wordpress', {})).toEqual([])
    expect(validateEventTriggerConfig('wordpress', { ignoreOwnComments: 'yes' }).length).toBe(1)
    expect(loadIntegrationManifest('wordpress')?.triggers.some(t => t.key === 'new_comment')).toBe(true)
  })

  it('returns new comments oldest first, strips HTML, and skips ids at or below the cursor', () => {
    const { events, lastId } = selectNewWordPressComments([comment(13), comment(10), comment(11)], cursor, { ownUserId: null, ignoreOwnComments: true })
    expect(events.map(e => e.id)).toEqual(['11', '13'])
    expect(events[0].payload.text).toBe('Hello & welcome')
    expect(events[0].payload.postId).toBe('5')
    expect(lastId).toBe(13)
  })

  it('drops the connected user own comments but still moves the cursor past them', () => {
    const items = [comment(11, 7), comment(12, 3)]
    const kept = selectNewWordPressComments(items, cursor, { ownUserId: 7, ignoreOwnComments: true })
    expect(kept.events.map(e => e.id)).toEqual(['12'])
    expect(kept.lastId).toBe(12)
    expect(selectNewWordPressComments(items, cursor, { ownUserId: 7, ignoreOwnComments: false }).events).toHaveLength(2)
    expect(selectNewWordPressComments([comment(11, 0)], cursor, { ownUserId: 7, ignoreOwnComments: true }).events).toHaveLength(1)
  })

  it('first poll records a baseline and emits nothing', async () => {
    setPublicHostFetchForTest(async () => json([comment(42)]))
    const result = await wordpressEventTriggerProvider.poll(ctx, {}, null)
    expect(result.events).toEqual([])
    expect(result.nextCursor).toEqual({ lastId: 42, credentialFingerprint: fingerprint })
  })

  it('poll emits new comments and looks up the connected user once', async () => {
    const urls: string[] = []
    setPublicHostFetchForTest(async (url: string) => {
      urls.push(String(url))
      if (String(url).includes('/users/me')) return json({ id: 7 })
      return json([comment(12, 3), comment(11, 7)])
    })
    const result = await wordpressEventTriggerProvider.poll(ctx, {}, cursor)
    expect(result.events.map(e => e.id)).toEqual(['12'])
    expect((result.nextCursor as { lastId: number }).lastId).toBe(12)
    expect(urls.filter(u => u.includes('/users/me'))).toHaveLength(1)
  })

  it('does not look up the user when nothing is new, and classifies a bad login as auth', async () => {
    setPublicHostFetchForTest(async () => json([comment(9)]))
    const quiet = await wordpressEventTriggerProvider.poll(ctx, {}, cursor)
    expect(quiet.events).toEqual([])
    setPublicHostFetchForTest(async () => json({ message: 'no' }, 401))
    await expect(wordpressEventTriggerProvider.poll(ctx, {}, cursor)).rejects.toMatchObject({ kind: 'auth' })
  })
})
