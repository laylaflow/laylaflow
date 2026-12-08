// Bluesky mention/reply/quote trigger using the authenticated AT Protocol account.
import { createHash } from 'crypto'
import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { EVENT_TRIGGER_MAX_EVENTS_PER_POLL } from '../helpers'
import { throwForProviderStatus } from './shared'

const XRPC = 'https://bsky.social/xrpc'
const PAGE_SIZE = 100
const MAX_PAGES = 5
const REASONS = new Set(['mention', 'reply', 'quote'])

type Cursor = { did: string; indexedAt: string; uri: string; credentialFingerprint: string }
type Notification = Record<string, unknown>

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}
function str(value: unknown, max = 2000): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}
function readCursor(value: unknown): Cursor | null {
  const raw = record(value)
  const did = str(raw.did, 200)
  const indexedAt = str(raw.indexedAt, 40)
  const uri = str(raw.uri, 2000)
  const credentialFingerprint = str(raw.credentialFingerprint, 64)
  if (!did || !indexedAt || !Number.isFinite(Date.parse(indexedAt)) || !/^[a-f0-9]{64}$/.test(credentialFingerprint)) return null
  return { did, indexedAt, uri, credentialFingerprint }
}
function isAfter(item: Notification, cursor: Cursor): boolean {
  const indexedAt = str(item.indexedAt, 40)
  if (!indexedAt || !Number.isFinite(Date.parse(indexedAt))) return false
  const time = Date.parse(indexedAt) - Date.parse(cursor.indexedAt)
  return time > 0 || (time === 0 && str(item.uri, 2000).localeCompare(cursor.uri) > 0)
}
function sortNotifications(items: Notification[]): Notification[] {
  return items.sort((a, b) => {
    const time = Date.parse(str(a.indexedAt, 40)) - Date.parse(str(b.indexedAt, 40))
    return time || str(a.uri, 2000).localeCompare(str(b.uri, 2000))
  })
}

/** Pure parser: keeps inbound mention/reply/quote notifications and emits oldest first. */
export function parseBlueskyNotifications(items: unknown[], cursor: Cursor): {
  events: { id: string; payload: Record<string, unknown>; cursor: unknown }[]
} {
  const unique = new Map<string, Notification>()
  for (const raw of items) {
    const item = record(raw)
    const uri = str(item.uri, 2000)
    const reason = str(item.reason, 40)
    if (!uri || !REASONS.has(reason) || !isAfter(item, cursor)) continue
    unique.set(uri, item)
  }
  const ordered = sortNotifications([...unique.values()]).slice(0, EVENT_TRIGGER_MAX_EVENTS_PER_POLL)
  let latest = cursor
  const events = ordered.map(item => {
    const uri = str(item.uri, 2000)
    const author = record(item.author)
    const post = record(item.record)
    const reason = str(item.reason, 40)
    const indexedAt = str(item.indexedAt, 40)
    const cid = str(item.cid, 500)
    const text = str(post.text, 10000)
    latest = { ...cursor, indexedAt, uri }
    return {
      id: uri,
      payload: {
        id: uri,
        platform: 'bluesky',
        kind: reason === 'mention' ? 'mention' : reason,
        sourceEventType: reason,
        direction: 'inbound',
        accountId: cursor.did,
        senderId: str(author.did, 200),
        senderName: str(author.displayName || author.handle, 200),
        username: str(author.handle, 200),
        text,
        messageType: 'post',
        timestamp: indexedAt,
        createdAt: indexedAt,
        conversationId: str(post.reply && record(post.reply).root && record(record(post.reply).root).uri, 2000) || uri,
        postId: uri,
        postUri: uri,
        postCid: cid,
        parentUri: str(post.reply && record(post.reply).parent && record(record(post.reply).parent).uri, 2000) || uri,
        parentCid: str(post.reply && record(post.reply).parent && record(record(post.reply).parent).cid, 500) || cid,
        rootUri: str(post.reply && record(post.reply).root && record(record(post.reply).root).uri, 2000) || uri,
        rootCid: str(post.reply && record(post.reply).root && record(record(post.reply).root).cid, 500) || cid,
        reason,
        url: `https://bsky.app/profile/${encodeURIComponent(str(author.handle || author.did, 200))}/post/${encodeURIComponent(uri.split('/').pop() || '')}`,
      },
      cursor: latest,
    }
  })
  return { events }
}

export const blueskyMentionsEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, _config, rawCursor): Promise<EventTriggerPollResult> {
    const auth = ctx.auth as Record<string, unknown>
    let token = str(auth.accessToken || auth.access_token || auth.apiKey || auth.token, 4000)
    const refreshToken = str(auth.refreshToken || auth.refresh_token, 4000)
    const identifier = str(auth.username || auth.handle, 300)
    const password = str(auth.password, 500)
    const request = async (method: string, params?: Record<string, string>, body?: Record<string, unknown>) => {
      const url = new URL(`${XRPC}/${method}`)
      for (const [key, value] of Object.entries(params || {})) url.searchParams.set(key, value)
      const response = await fetchWithoutRedirects(url, {
        method: body ? 'POST' : 'GET',
        headers: { Accept: 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: ctx.signal ?? AbortSignal.timeout(20000),
      })
      const data = await readBoundedJson<Record<string, unknown>>(response)
      if (!response.ok) throwForProviderStatus('Bluesky', response, data)
      return data
    }
    const refresh = async () => {
      if (!refreshToken) return false
      token = refreshToken
      const refreshed = await request('com.atproto.server.refreshSession')
      const accessJwt = str(refreshed.accessJwt, 4000)
      if (!accessJwt) return false
      token = accessJwt
      return true
    }
    if (!token && refreshToken) await refresh()
    if (!token && identifier && password) {
      const created = await request('com.atproto.server.createSession', undefined, { identifier, password })
      token = str(created.accessJwt, 4000)
    }
    if (!token) throw new EventTriggerPollError('auth', 'Bluesky requires an access token or a handle and app password', 401)

    // Resolve the current DID on every poll. Expired access JWTs are refreshed
    // once with the stored refresh token; a password-backed credential can
    // establish a fresh session when no refresh token was stored.
    let session: Record<string, unknown>
    try {
      session = await request('com.atproto.server.getSession')
    } catch (error) {
      const authFailure = error instanceof EventTriggerPollError && error.kind === 'auth'
      if (!authFailure) throw error
      if (refreshToken) {
        await refresh()
        session = await request('com.atproto.server.getSession')
      } else if (identifier && password) {
        const created = await request('com.atproto.server.createSession', undefined, { identifier, password })
        token = str(created.accessJwt, 4000)
        session = await request('com.atproto.server.getSession')
      } else {
        throw error
      }
    }
    const did = str(session.did, 200)
    if (!did) throw new EventTriggerPollError('permanent', 'Bluesky did not return the authenticated account DID')
    const fingerprint = createHash('sha256').update(did).digest('hex')
    const current = rawCursor == null ? null : readCursor(rawCursor)
    if (rawCursor != null && !current) throw new EventTriggerPollError('permanent', 'Stored Bluesky notification cursor is unreadable; re-save the trigger to reset it')
    if (!current || current.did !== did || current.credentialFingerprint !== fingerprint) {
      const baseline = await request('app.bsky.notification.listNotifications', { limit: '1' })
      const latest = Array.isArray(baseline.notifications) ? record(baseline.notifications[0]) : {}
      return { events: [], nextCursor: { did, indexedAt: str(latest.indexedAt, 40) || new Date().toISOString(), uri: str(latest.uri, 2000), credentialFingerprint: fingerprint } satisfies Cursor }
    }

    const all: Notification[] = []
    let pageCursor = ''
    for (let page = 0; page < MAX_PAGES; page++) {
      const params: Record<string, string> = { limit: String(PAGE_SIZE) }
      if (pageCursor) params.cursor = pageCursor
      const result = await request('app.bsky.notification.listNotifications', params)
      const notifications = Array.isArray(result.notifications) ? result.notifications : []
      all.push(...notifications.map(record))
      const foundOld = notifications.some(item => !isAfter(record(item), current))
      pageCursor = str(result.cursor, 2000)
      if (foundOld || !pageCursor || notifications.length < PAGE_SIZE) break
    }
    const parsed = parseBlueskyNotifications(all, current)
    return { events: parsed.events, nextCursor: parsed.events.length ? parsed.events[parsed.events.length - 1].cursor : current }
  },
}
