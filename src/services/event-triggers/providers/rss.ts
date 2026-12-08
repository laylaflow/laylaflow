// RSS / Atom "new item" trigger. No credential: the feed is a public HTTPS URL, fetched with the same
// size-capped, SSRF-safe reader the Virtual Office uses. The first poll records the items already in the
// feed (a baseline, nothing fires); later polls emit only items whose id was not seen before, oldest first.

import crypto from 'node:crypto'
import { fetchOfficeFeedItems, OfficeFeedError, type OfficeFeedItem } from '@/services/rss-feed'
import { EVENT_TRIGGER_MAX_EVENTS_PER_POLL } from '../helpers'
import { EventTriggerPollError, type EventTriggerPollEvent, type EventTriggerPollResult, type EventTriggerProvider } from '../types'

const MAX_SEEN = 400

export const RSS_FEED_URL_MAX = 2000

/** Warnings for an RSS trigger config; empty means usable. */
export function validateRssConfig(config: Record<string, unknown>): string[] {
  const url = typeof config.feedUrl === 'string' ? config.feedUrl.trim() : ''
  if (!url) return ['RSS trigger needs a feed URL (https://…).']
  if (url.length > RSS_FEED_URL_MAX) return [`RSS feed URL is too long (${RSS_FEED_URL_MAX} characters maximum).`]
  let parsed: URL
  try { parsed = new URL(url) } catch { return ['RSS feed URL is not a valid URL.'] }
  if (parsed.protocol !== 'https:') return ['RSS feed URL must start with https://.']
  if (parsed.username || parsed.password) return ['RSS feed URL must not contain a username or password.']
  return []
}

function readSeen(cursor: unknown): string[] | null {
  if (!cursor || typeof cursor !== 'object') return null
  const seen = (cursor as Record<string, unknown>).seen
  return Array.isArray(seen) ? seen.filter((item): item is string => typeof item === 'string') : null
}

const keyOf = (item: OfficeFeedItem) => crypto.createHash('sha256').update(item.guid || item.link || item.title).digest('hex').slice(0, 24)

/** Pure: what is new relative to the seen list, oldest first, and the cursor after each delivered item. */
export function diffFeed(items: OfficeFeedItem[], seen: string[] | null, feedUrl: string, limit = EVENT_TRIGGER_MAX_EVENTS_PER_POLL): EventTriggerPollResult {
  const keyed = items.map(item => ({ item, key: keyOf(item) }))
  if (seen === null) {
    return { events: [], nextCursor: { seen: keyed.map(entry => entry.key).slice(0, MAX_SEEN) } }
  }
  const known = new Set(seen)
  const fresh = keyed.filter(entry => !known.has(entry.key)).reverse()
  const delivered = fresh.slice(0, limit)
  const trail = [...seen]
  const events: EventTriggerPollEvent[] = delivered.map(({ item, key }) => {
    trail.push(key)
    return {
      id: `rss:${key}`,
      payload: {
        title: item.title, link: item.link, summary: item.summary, author: item.author,
        imageUrl: item.imageUrl, publishedAt: item.publishedAt, guid: item.guid, feedUrl,
      },
      cursor: { seen: trail.slice(-MAX_SEEN) },
    }
  })
  return { events, nextCursor: { seen: trail.slice(-MAX_SEEN) } }
}

export const rssEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, config, cursor) {
    const feedUrl = typeof config.feedUrl === 'string' ? config.feedUrl.trim() : ''
    let items: OfficeFeedItem[]
    try {
      items = await fetchOfficeFeedItems(feedUrl, ctx.signal ?? new AbortController().signal)
    } catch (error) {
      if (error instanceof OfficeFeedError) throw new EventTriggerPollError(error.retryable ? 'server' : 'permanent', error.message)
      throw new EventTriggerPollError('server', 'The RSS feed could not be read')
    }
    return diffFeed(items, readSeen(cursor), feedUrl)
  },
}
