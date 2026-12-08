import { describe, expect, it } from 'bun:test'
import { EVENT_TRIGGER_PROVIDERS } from '@/services/event-triggers'
import { INTEGRATION_EVENTS } from '@/services/event-triggers/types'
import { EVENT_TRIGGER_INTEGRATION_OPTIONS } from '@/lib/event-trigger-options'
import { loadIntegrationManifest } from '@/services/connector-sdk'
import { parseBlueskyNotifications, blueskyMentionsEventTriggerProvider } from '@/services/event-triggers/providers/bluesky'

const cursor = {
  did: 'did:plc:connected',
  indexedAt: '2026-11-30T08:00:00.000Z',
  uri: 'at://did:plc:connected/app.bsky.feed.post/old',
  credentialFingerprint: 'a'.repeat(64),
}

describe('Bluesky mention trigger', () => {
  it('registers the provider and new mention event in the UI and runtime manifest', () => {
    expect(EVENT_TRIGGER_PROVIDERS.bluesky).toBe(blueskyMentionsEventTriggerProvider)
    expect(INTEGRATION_EVENTS.bluesky).toBe('new_mention')
    expect(EVENT_TRIGGER_INTEGRATION_OPTIONS.some(option => option.id === 'bluesky' && option.event === 'new_mention')).toBe(true)
    expect(loadIntegrationManifest('bluesky')?.triggers.some(trigger => trigger.key === 'new_mention')).toBe(true)
    expect(loadIntegrationManifest('bluesky')?.operations.some(operation => operation.key === 'reply_to_post')).toBe(true)
  })

  it('normalizes mention, reply and quote notifications in chronological order', () => {
    const result = parseBlueskyNotifications([
      { uri: 'at://did:plc:a/app.bsky.feed.post/3', cid: 'cid3', reason: 'quote', indexedAt: '2026-11-30T08:03:00Z', author: { did: 'did:plc:a', handle: 'ada.test' }, record: { text: 'Quoted', reply: null } },
      { uri: 'at://did:plc:b/app.bsky.feed.post/2', cid: 'cid2', reason: 'reply', indexedAt: '2026-11-30T08:02:00Z', author: { did: 'did:plc:b', handle: 'tunde.test' }, record: { text: 'Reply', reply: { root: { uri: 'at://root', cid: 'rootcid' }, parent: { uri: 'at://parent', cid: 'parentcid' } } } },
      { uri: 'at://did:plc:c/app.bsky.feed.post/1', cid: 'cid1', reason: 'mention', indexedAt: '2026-11-30T08:01:00Z', author: { did: 'did:plc:c', handle: 'joy.test' }, record: { text: 'Mention' } },
      { uri: 'at://did:plc:d/app.bsky.feed.post/0', cid: 'cid0', reason: 'like', indexedAt: '2026-11-30T08:00:00Z', author: { handle: 'skip.test' }, record: { text: 'Like' } },
    ], cursor)
    expect(result.events.map(event => event.payload.reason)).toEqual(['mention', 'reply', 'quote'])
    expect(result.events[1].payload).toMatchObject({ platform: 'bluesky', direction: 'inbound', text: 'Reply', rootUri: 'at://root', rootCid: 'rootcid', parentUri: 'at://parent', parentCid: 'parentcid' })
    expect(result.events[2].id).toContain('/3')
  })
})
