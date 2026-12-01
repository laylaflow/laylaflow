import { describe, expect, test } from 'bun:test'
import { diffFeed, validateRssConfig } from '@/services/event-triggers/providers/rss'
import { CREDENTIALLESS_EVENT_TRIGGER_INTEGRATIONS, EVENT_TRIGGER_INTEGRATIONS, INTEGRATION_EVENTS, isCredentiallessEventTrigger, isEventTriggerIntegration } from '@/services/event-triggers/types'
import { EVENT_TRIGGER_INTEGRATION_OPTIONS } from '@/lib/event-trigger-options'

const item = (guid: string) => ({ guid, title: `T ${guid}`, link: `https://x.com/${guid}`, summary: 's', author: 'a', imageUrl: '', publishedAt: null })
const url = 'https://x.com/feed.xml'

describe('RSS event trigger', () => {
  test('first poll records a baseline and fires nothing', () => {
    const result = diffFeed([item('c'), item('b'), item('a')], null, url)
    expect(result.events).toEqual([])
    expect((result.nextCursor as { seen: string[] }).seen).toHaveLength(3)
  })
  test('later polls emit only new items, oldest first, once', () => {
    const base = diffFeed([item('b'), item('a')], null, url).nextCursor as { seen: string[] }
    const next = diffFeed([item('d'), item('c'), item('b'), item('a')], base.seen, url)
    expect(next.events.map(e => (e.payload as { guid: string }).guid)).toEqual(['c', 'd'])
    expect((next.events[0].payload as { feedUrl: string }).feedUrl).toBe(url)
    const again = diffFeed([item('d'), item('c'), item('b'), item('a')], (next.nextCursor as { seen: string[] }).seen, url)
    expect(again.events).toEqual([])
  })
  test('the cursor after each event covers only what was delivered so far', () => {
    const base = diffFeed([item('a')], null, url).nextCursor as { seen: string[] }
    const result = diffFeed([item('c'), item('b'), item('a')], base.seen, url, 1)
    expect(result.events).toHaveLength(1)
    const after = diffFeed([item('c'), item('b'), item('a')], (result.nextCursor as { seen: string[] }).seen, url, 1)
    expect((after.events[0].payload as { guid: string }).guid).toBe('c')
  })
  test('config needs a public https URL', () => {
    expect(validateRssConfig({})).not.toEqual([])
    expect(validateRssConfig({ feedUrl: 'http://x.com/feed' })).not.toEqual([])
    expect(validateRssConfig({ feedUrl: 'https://user:pw@x.com/feed' })).not.toEqual([])
    expect(validateRssConfig({ feedUrl: 'not a url' })).not.toEqual([])
    expect(validateRssConfig({ feedUrl: url })).toEqual([])
  })
  test('is registered as credential-less and only rss is', () => {
    expect(isEventTriggerIntegration('rss')).toBe(true)
    expect(EVENT_TRIGGER_INTEGRATIONS).toContain('rss')
    expect(INTEGRATION_EVENTS.rss).toBe('new_item')
    expect(CREDENTIALLESS_EVENT_TRIGGER_INTEGRATIONS).toEqual(['rss'])
    expect(isCredentiallessEventTrigger('gmail')).toBe(false)
    expect(EVENT_TRIGGER_INTEGRATION_OPTIONS.find(o => o.id === 'rss')?.event).toBe('new_item')
  })
})
