import { describe, expect, it, afterEach } from 'bun:test'
import { EVENT_TRIGGER_PROVIDERS, validateEventTriggerConfig } from '@/services/event-triggers'
import { INTEGRATION_EVENTS } from '@/services/event-triggers/types'
import { selectNewInstagramComments } from '@/services/event-triggers/providers/instagram'
import { EVENT_TRIGGER_INTEGRATION_OPTIONS } from '@/lib/event-trigger-options'
import type { ConnectorContext } from '@/services/connectors/types'

const c = (id: string, timestamp: string) => ({ id, text: `t${id}`, username: 'u', timestamp, mediaId: 'm1', permalink: 'https://instagram.com/p/x' })

describe('Instagram new-comment trigger', () => {
  const originalFetch = globalThis.fetch
  afterEach(() => { globalThis.fetch = originalFetch })

  it('is registered with the new_comment event and a UI option', () => {
    expect(EVENT_TRIGGER_PROVIDERS.instagram).toBeDefined()
    expect(INTEGRATION_EVENTS.instagram).toBe('new_comment')
    expect(EVENT_TRIGGER_INTEGRATION_OPTIONS.some((o) => o.id === 'instagram' && o.event === 'new_comment')).toBe(true)
    expect(validateEventTriggerConfig('instagram', {})).toEqual([])
  })

  it('only returns comments newer than the cursor, oldest first, without replaying', () => {
    const cursor = { lastTimestamp: '2026-01-01T00:00:10Z', seenAtLast: ['2'] }
    const { events } = selectNewInstagramComments([
      c('3', '2026-01-01T00:00:20Z'), c('2', '2026-01-01T00:00:10Z'), c('1', '2026-01-01T00:00:05Z'), c('4', '2026-01-01T00:00:10Z'),
    ], cursor)
    expect(events.map((e) => e.id)).toEqual(['4', '3'])
    const again = selectNewInstagramComments([c('3', '2026-01-01T00:00:20Z'), c('4', '2026-01-01T00:00:10Z')], events[events.length - 1].cursor as typeof cursor)
    expect(again.events).toEqual([])
  })

  it('baseline fetches nothing; later poll reads media then comments and never leaks the token', async () => {
    const urls: string[] = []
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input)
      urls.push(url)
      const body = url.includes('/comments')
        ? { data: [{ id: 'c9', text: 'price?', username: 'amy', timestamp: '2999-01-01T00:00:00+0000' }] }
        : { data: [{ id: 'm1', permalink: 'https://instagram.com/p/x' }] }
      return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch
    const ctx: ConnectorContext = { auth: { type: 'api_key', accessToken: 'tok', instagramAccountId: '1784' } as ConnectorContext['auth'], env: {} }
    const baseline = await EVENT_TRIGGER_PROVIDERS.instagram!.poll(ctx, {}, null)
    expect(baseline.events).toEqual([])
    expect(urls.length).toBe(0)
    const result = await EVENT_TRIGGER_PROVIDERS.instagram!.poll(ctx, {}, baseline.nextCursor)
    expect(urls[0]).toContain('graph.facebook.com/v21.0/1784/media')
    expect(urls[1]).toContain('/m1/comments')
    expect(result.events.length).toBe(1)
    expect(result.events[0].payload.text).toBe('price?')
    expect(JSON.stringify(result.events[0].payload)).not.toContain('tok')
  })
})
