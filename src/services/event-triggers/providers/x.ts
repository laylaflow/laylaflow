// X (Twitter) "new mention" event trigger provider.
//
// Uses the official X API v2 user mentions timeline. The first poll reads a
// bounded baseline watermark so existing mentions are never replayed. Later
// polls use since_id (or start_time until the account has its first mention),
// deliver oldest first, and advance the cursor one event at a time.
//
// Required OAuth user scopes: tweet.read and users.read. The access token is
// used only in the Authorization header and never enters event payloads.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { EVENT_TRIGGER_MAX_EVENTS_PER_POLL } from '../helpers'
import { throwForProviderStatus } from './shared'

const X_API = 'https://api.x.com/2'
const PAGE_SIZE = 100
const MAX_PAGES = 5
const TWEET_FIELDS = 'id,text,author_id,created_at,conversation_id,in_reply_to_user_id'
const USER_FIELDS = 'id,name,username'

export interface XMentionsCursor {
  userId: string
  sinceId: string
  startedAt: string
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function str(value: unknown, max = 500): string {
  return typeof value === 'string' ? value.slice(0, max) : ''
}

function numericId(value: unknown): string {
  const id = str(value, 24)
  return /^\d{1,19}$/.test(id) ? id : ''
}

function compareIds(a: string, b: string): number {
  const aa = BigInt(a)
  const bb = BigInt(b)
  return aa < bb ? -1 : aa > bb ? 1 : 0
}

function readCursor(value: unknown): XMentionsCursor | null {
  const raw = record(value)
  const userId = numericId(raw.userId)
  const sinceId = numericId(raw.sinceId)
  const startedAt = str(raw.startedAt, 40)
  if (!userId || !startedAt || !Number.isFinite(Date.parse(startedAt))) return null
  return { userId, sinceId, startedAt }
}

export interface XMention {
  id: string
  text: string
  authorId: string
  username: string
  createdAt: string
  conversationId: string
  inReplyToUserId: string
}

/** Parse a v2 mentions response, deduplicate it, and return events oldest first. */
export function parseXMentionsResponse(
  bodies: unknown[],
  cursor: XMentionsCursor,
): { events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] } {
  const users = new Map<string, string>()
  const candidates = new Map<string, XMention>()
  for (const rawBody of bodies) {
    const body = record(rawBody)
    const includes = record(body.includes)
    for (const rawUser of Array.isArray(includes.users) ? includes.users : []) {
      const user = record(rawUser)
      const id = numericId(user.id)
      const username = str(user.username, 100)
      if (id && username) users.set(id, username)
    }
    for (const rawTweet of Array.isArray(body.data) ? body.data : []) {
      const tweet = record(rawTweet)
      const id = numericId(tweet.id)
      if (!id || (cursor.sinceId && compareIds(id, cursor.sinceId) <= 0)) continue
      const createdAt = str(tweet.created_at, 40)
      if (!createdAt || !Number.isFinite(Date.parse(createdAt))) continue
      const authorId = numericId(tweet.author_id)
      candidates.set(id, {
        id,
        text: str(tweet.text, 10_000),
        authorId,
        username: authorId ? users.get(authorId) || '' : '',
        createdAt,
        conversationId: numericId(tweet.conversation_id),
        inReplyToUserId: numericId(tweet.in_reply_to_user_id),
      })
    }
  }
  const ordered = [...candidates.values()].sort((a, b) => compareIds(a.id, b.id)).slice(0, EVENT_TRIGGER_MAX_EVENTS_PER_POLL)
  let sinceId = cursor.sinceId
  const events = ordered.map(tweet => {
    sinceId = tweet.id
    return {
      id: tweet.id,
      payload: {
        id: tweet.id,
        platform: 'x',
        kind: 'mention',
        sourceEventType: 'mentions',
        direction: 'inbound',
        accountId: cursor.userId,
        senderId: tweet.authorId,
        senderName: tweet.username,
        recipientId: cursor.userId,
        text: tweet.text,
        messageType: 'post',
        timestamp: tweet.createdAt,
        conversationId: tweet.conversationId,
        postId: tweet.id,
        mediaId: '',
        status: '',
        attachments: [],
        authorId: tweet.authorId,
        username: tweet.username,
        createdAt: tweet.createdAt,
        inReplyToUserId: tweet.inReplyToUserId,
        url: `https://x.com/i/status/${tweet.id}`,
      },
      cursor: { ...cursor, sinceId },
    }
  })
  return { events }
}

export const xMentionsEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, _config, rawCursor): Promise<EventTriggerPollResult> {
    const auth = ctx.auth as Record<string, unknown>
    const token = String(auth.accessToken || auth.access_token || auth.token || auth.apiKey || '')
    if (!token) throw new EventTriggerPollError('auth', 'X credential has no access token', 401)

    const request = async (url: string): Promise<Record<string, unknown>> => {
      const response = await fetchWithoutRedirects(url, {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        signal: ctx.signal ?? AbortSignal.timeout(20_000),
      })
      const body = await readBoundedJson<Record<string, unknown>>(response)
      throwForProviderStatus('X', response, body)
      return body
    }

    // Resolve the authenticated account each time so a credential reconnect to
    // a different X account cannot silently continue with the previous cursor.
    const me = await request(`${X_API}/users/me?user.fields=id`)
    const userId = numericId(record(me.data).id)
    if (!userId) throw new EventTriggerPollError('permanent', 'X could not identify the connected account. Reconnect with an OAuth user token that has users.read.')

    const current = rawCursor === null || rawCursor === undefined ? null : readCursor(rawCursor)
    if (rawCursor !== null && rawCursor !== undefined && !current) {
      throw new EventTriggerPollError('permanent', 'Stored X mentions cursor is unreadable; re-save the trigger to reset it')
    }
    if (current && current.userId !== userId) {
      throw new EventTriggerPollError('permanent', 'The connected X account changed. Re-save the trigger to establish a new baseline.')
    }

    if (!current) {
      const baselineParams = new URLSearchParams({ max_results: '5', 'tweet.fields': 'id' })
      const baseline = await request(`${X_API}/users/${userId}/mentions?${baselineParams.toString()}`)
      const data = Array.isArray(baseline.data) ? baseline.data : []
      const ids = data.map(item => numericId(record(item).id)).filter(Boolean)
      let newest = ''
      for (const id of ids) if (!newest || compareIds(id, newest) > 0) newest = id
      return {
        events: [],
        nextCursor: { userId, sinceId: newest, startedAt: new Date().toISOString() } satisfies XMentionsCursor,
      }
    }

    const bodies: Record<string, unknown>[] = []
    let pageToken = ''
    for (let page = 0; page < MAX_PAGES; page++) {
      const params = new URLSearchParams({
        max_results: String(PAGE_SIZE),
        'tweet.fields': TWEET_FIELDS,
        expansions: 'author_id',
        'user.fields': USER_FIELDS,
      })
      if (current.sinceId) params.set('since_id', current.sinceId)
      else params.set('start_time', current.startedAt)
      if (pageToken) params.set('pagination_token', pageToken)
      const body = await request(`${X_API}/users/${userId}/mentions?${params.toString()}`)
      bodies.push(body)
      const meta = record(body.meta)
      pageToken = str(meta.next_token, 1000)
      if (!pageToken) break
    }

    const { events } = parseXMentionsResponse(bodies, current)
    return {
      events,
      nextCursor: events.length > 0 ? events[events.length - 1].cursor : current,
    }
  },
}
