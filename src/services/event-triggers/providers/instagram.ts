// Instagram "new comment" event trigger provider.
//
// The Meta Graph API has no "comments since" feed, so each poll lists the
// Business Account's most recent posts and reads the newest comments on each.
// A comment fires once: its id is remembered together with its timestamp.
//
// Baseline (cursor null): cursor at "now", nothing fires, no API call. A new
// trigger never replays existing comments.
//
// Payload: comment id, text, username, timestamp, media id and permalink.
// Never carries the access token.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { EVENT_TRIGGER_MAX_EVENTS_PER_POLL } from '../helpers'
import { throwForProviderStatus } from './shared'

const GRAPH = 'https://graph.facebook.com/v21.0'
/** Recent posts scanned per poll, and comments read per post. Older posts are not watched. */
const MEDIA_SCANNED = 10
const COMMENTS_PER_MEDIA = 50

export interface InstagramCursor {
  /** ISO time of the newest comment already delivered. */
  lastTimestamp: string
  /** Comment ids already delivered at exactly `lastTimestamp` (Instagram timestamps have one-second resolution). */
  seenAtLast: string[]
}

export interface InstagramComment {
  id: string
  text: string
  username: string
  timestamp: string
  mediaId: string
  permalink: string
}

/** The comments that are new since the cursor, oldest first. Exported for tests. */
export function selectNewInstagramComments(comments: InstagramComment[], cursor: InstagramCursor): { events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] } {
  const lastMs = Date.parse(cursor.lastTimestamp)
  const seenAtLast = new Set(cursor.seenAtLast)
  const unique = new Map<string, InstagramComment>()
  for (const comment of comments) {
    const ms = Date.parse(comment.timestamp)
    if (!comment.id || !Number.isFinite(ms)) continue
    if (Number.isFinite(lastMs) && (ms < lastMs || (ms === lastMs && seenAtLast.has(comment.id)))) continue
    unique.set(comment.id, comment)
  }
  const ordered = [...unique.values()].sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp) || a.id.localeCompare(b.id))
    .slice(0, EVENT_TRIGGER_MAX_EVENTS_PER_POLL)
  let position = { lastTimestamp: cursor.lastTimestamp, seenAtLast: [...cursor.seenAtLast] }
  const events = ordered.map((comment) => {
    position = Date.parse(comment.timestamp) === Date.parse(position.lastTimestamp)
      ? { lastTimestamp: position.lastTimestamp, seenAtLast: [...position.seenAtLast, comment.id] }
      : { lastTimestamp: comment.timestamp, seenAtLast: [comment.id] }
    return {
      id: comment.id,
      payload: { id: comment.id, text: comment.text, username: comment.username, timestamp: comment.timestamp, mediaId: comment.mediaId, permalink: comment.permalink },
      cursor: position,
    }
  })
  return { events }
}

function readCursor(value: unknown): InstagramCursor {
  const raw = value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
  return {
    lastTimestamp: typeof raw.lastTimestamp === 'string' ? raw.lastTimestamp : '',
    seenAtLast: Array.isArray(raw.seenAtLast) ? raw.seenAtLast.filter((id): id is string => typeof id === 'string').slice(-200) : [],
  }
}

export const instagramEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, _config, cursor): Promise<EventTriggerPollResult> {
    const auth = ctx.auth as Record<string, unknown>
    const token = String(auth.accessToken || auth.access_token || auth.apiKey || auth.token || '')
    const accountId = String(auth.instagramAccountId || auth.instagram_account_id || '')
    if (!token) throw new EventTriggerPollError('auth', 'Instagram credential has no access token', 401)
    if (!accountId) throw new EventTriggerPollError('permanent', 'Instagram credential has no instagram_account_id (the Business Account id)', 400)

    // Baseline: remember "now", fetch nothing.
    if (cursor === null || cursor === undefined) {
      return { events: [], nextCursor: { lastTimestamp: new Date().toISOString(), seenAtLast: [] } satisfies InstagramCursor }
    }
    const current = readCursor(cursor)

    const get = async (path: string, params: Record<string, string>) => {
      const url = `${GRAPH}/${path.split('/').map(encodeURIComponent).join('/')}?${new URLSearchParams({ ...params, access_token: token }).toString()}`
      const response = await fetchWithoutRedirects(url, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: ctx.signal ?? AbortSignal.timeout(20_000),
      })
      const body = await readBoundedJson<Record<string, unknown>>(response)
      throwForProviderStatus('Instagram', response, body)
      return body
    }

    const media = await get(`${accountId}/media`, { fields: 'id,permalink', limit: String(MEDIA_SCANNED) })
    const posts = Array.isArray(media.data) ? (media.data as Record<string, unknown>[]) : []
    const comments: InstagramComment[] = []
    for (const post of posts) {
      const mediaId = typeof post.id === 'string' ? post.id : ''
      if (!mediaId) continue
      const permalink = typeof post.permalink === 'string' ? post.permalink : ''
      const page = await get(`${mediaId}/comments`, { fields: 'id,text,timestamp,username', limit: String(COMMENTS_PER_MEDIA) })
      for (const raw of Array.isArray(page.data) ? (page.data as Record<string, unknown>[]) : []) {
        comments.push({
          id: typeof raw.id === 'string' ? raw.id : '',
          text: typeof raw.text === 'string' ? raw.text : '',
          username: typeof raw.username === 'string' ? raw.username : '',
          timestamp: typeof raw.timestamp === 'string' ? raw.timestamp : '',
          mediaId,
          permalink,
        })
      }
    }
    const { events } = selectNewInstagramComments(comments, current)
    return { events, nextCursor: events.length > 0 ? events[events.length - 1].cursor : current }
  },
}
