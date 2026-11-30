// Mastodon "new mention" trigger provider.
//
// Polls the authenticated account's notification inbox using the official
// /api/v1/notifications endpoint. The initial poll establishes a watermark;
// subsequent polls use since_id and bounded max_id pagination. Each mention
// is emitted as one normalized social event so the shared workflow path can
// process it independently.

import crypto from 'crypto'
import { fetchToPublicHost } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { EVENT_TRIGGER_MAX_EVENTS_PER_POLL } from '../helpers'
import { throwForProviderStatus } from './shared'

const PAGE_SIZE = 80
const MAX_PAGES = 5

export interface MastodonMentionsCursor {
  sinceId: string
  startedAt: string
  credentialFingerprint: string
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function str(value: unknown, max = 500): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

function normalizeBaseUrl(value: string): string {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new EventTriggerPollError('permanent', 'Mastodon credential requires a valid instance URL such as https://mastodon.social')
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || (url.pathname !== '/' && url.pathname !== '')) {
    throw new EventTriggerPollError('permanent', 'Mastodon instance URL must be an HTTPS origin without credentials, path, query or fragment')
  }
  return url.origin
}

function readCursor(value: unknown): MastodonMentionsCursor | null {
  const raw = record(value)
  const startedAt = str(raw.startedAt, 40)
  const credentialFingerprint = str(raw.credentialFingerprint, 64)
  if (!startedAt || !Number.isFinite(Date.parse(startedAt)) || !/^[a-f0-9]{64}$/.test(credentialFingerprint)) return null
  return {
    sinceId: str(raw.sinceId, 200),
    startedAt,
    credentialFingerprint,
  }
}

function htmlToText(value: unknown): string {
  return str(value, 20_000)
    .replace(/<br\s*\/?\s*>/gi, ' ')
    .replace(/<\/(p|div|li|blockquote)>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 10_000)
}

function compareIds(a: string, b: string): number {
  if (/^\d+$/.test(a) && /^\d+$/.test(b)) {
    const aa = BigInt(a)
    const bb = BigInt(b)
    return aa < bb ? -1 : aa > bb ? 1 : 0
  }
  return a.localeCompare(b)
}

/** Convert one or more Mastodon notification pages into oldest-first mention events. */
export function parseMastodonMentions(
  pages: unknown[][],
  cursor: MastodonMentionsCursor,
): { events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] } {
  const unique = new Map<string, Record<string, unknown>>()
  for (const page of pages) {
    for (const rawNotification of page) {
      const notification = record(rawNotification)
      const id = str(notification.id, 200)
      if (!id || notification.type !== 'mention') continue
      const createdAt = str(notification.created_at, 40)
      if (!createdAt || !Number.isFinite(Date.parse(createdAt))) continue
      if (!cursor.sinceId && Date.parse(createdAt) <= Date.parse(cursor.startedAt)) continue
      unique.set(id, notification)
    }
  }

  const ordered = [...unique.values()].sort((a, b) => {
    const time = Date.parse(str(a.created_at, 40)) - Date.parse(str(b.created_at, 40))
    return time || compareIds(str(a.id), str(b.id))
  }).slice(0, EVENT_TRIGGER_MAX_EVENTS_PER_POLL)

  let sinceId = cursor.sinceId
  const events = ordered.map(notification => {
    const id = str(notification.id, 200)
    const account = record(notification.account)
    const status = record(notification.status)
    const statusAccount = record(status.account)
    const sender = Object.keys(account).length ? account : statusAccount
    const createdAt = str(notification.created_at || status.created_at, 40)
    const statusId = str(status.id, 200)
    const url = str(status.url, 2000)
    const text = htmlToText(status.content)
    sinceId = id

    const attachments = (Array.isArray(status.media_attachments) ? status.media_attachments : []).slice(0, 10).map(raw => {
      const media = record(raw)
      return {
        type: str(media.type, 40),
        id: str(media.id, 200),
        url: str(media.url, 2000),
        mimeType: str(media.mime_type, 120),
        filename: str(media.description, 255),
      }
    }).filter(media => media.type || media.id || media.url)

    return {
      id,
      payload: {
        id,
        platform: 'mastodon',
        kind: 'mention',
        sourceEventType: 'mention',
        direction: 'inbound',
        accountId: '',
        senderId: str(sender.id, 200),
        senderName: str(sender.display_name || sender.username, 200),
        recipientId: '',
        text,
        messageType: 'status',
        timestamp: createdAt,
        conversationId: str(status.in_reply_to_id || statusId, 200),
        postId: statusId,
        mediaId: '',
        status: '',
        attachments,
        notificationId: id,
        statusId,
        username: str(sender.username, 100),
        acct: str(sender.acct, 200),
        displayName: str(sender.display_name, 200),
        createdAt,
        url,
        inReplyToId: str(status.in_reply_to_id, 200),
        inReplyToAccountId: str(status.in_reply_to_account_id, 200),
      },
      cursor: { ...cursor, sinceId },
    }
  })
  return { events }
}

export const mastodonMentionsEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, _config, rawCursor): Promise<EventTriggerPollResult> {
    const auth = ctx.auth as Record<string, unknown>
    const token = String(auth.accessToken || auth.access_token || auth.apiKey || auth.token || '')
    if (!token) throw new EventTriggerPollError('auth', 'Mastodon credential has no access token', 401)
    const baseUrl = normalizeBaseUrl(String(auth.baseUrl || auth.base_url || ''))
    const stableCredential = String(auth.refreshToken || auth.refresh_token || auth.accountId || auth.account_id || token)
    const credentialFingerprint = crypto.createHash('sha256').update(`${baseUrl}\n${stableCredential}`).digest('hex')

    const request = async (params: URLSearchParams): Promise<unknown[]> => {
      const url = new URL('/api/v1/notifications', baseUrl)
      url.search = params.toString()
      const response = await fetchToPublicHost(url.toString(), {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        signal: ctx.signal ?? AbortSignal.timeout(20_000),
      })
      const body = await readBoundedJson<unknown>(response)
      if (response.status === 403) {
        throw new EventTriggerPollError('auth', 'Mastodon token requires the read:notifications OAuth scope', 403)
      }
      throwForProviderStatus('Mastodon', response, record(body))
      if (!Array.isArray(body)) throw new EventTriggerPollError('permanent', 'Mastodon returned an invalid notifications response', response.status)
      return body
    }

    const current = rawCursor === null || rawCursor === undefined ? null : readCursor(rawCursor)
    if (rawCursor !== null && rawCursor !== undefined && !current) {
      throw new EventTriggerPollError('permanent', 'Stored Mastodon mentions cursor is unreadable; re-save the trigger to reset it')
    }

    // Reconnects or account changes establish a fresh watermark rather than
    // replaying the previous account's notifications.
    if (!current || current.credentialFingerprint !== credentialFingerprint) {
      const baselineParams = new URLSearchParams({ limit: '1' })
      baselineParams.append('types[]', 'mention')
      const baseline = await request(baselineParams)
      const latest = record(baseline[0])
      return {
        events: [],
        nextCursor: {
          sinceId: str(latest.id, 200),
          startedAt: new Date().toISOString(),
          credentialFingerprint,
        } satisfies MastodonMentionsCursor,
      }
    }

    const pages: unknown[][] = []
    let maxId = ''
    for (let page = 0; page < MAX_PAGES; page++) {
      const params = new URLSearchParams({ limit: String(PAGE_SIZE) })
      params.append('types[]', 'mention')
      if (current.sinceId) params.set('since_id', current.sinceId)
      if (maxId) params.set('max_id', maxId)
      const items = await request(params)
      if (items.length === 0) break
      pages.push(items)
      if (items.length < PAGE_SIZE) break
      const nextMaxId = str(record(items[items.length - 1]).id, 200)
      if (!nextMaxId || nextMaxId === maxId) break
      maxId = nextMaxId
    }

    const { events } = parseMastodonMentions(pages, current)
    return {
      events,
      nextCursor: events.length > 0 ? events[events.length - 1].cursor : current,
    }
  },
}
