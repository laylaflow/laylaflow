// Slack "new channel message" event trigger provider.
//
// conversations.history returns a channel's messages newest first. We poll it with `oldest` set to the last
// delivered message timestamp (exclusive), scan up to MAX_PAGES pages, and deliver the new messages oldest
// first so the cursor only ever moves forward.
//
// Baseline (cursor null): the cursor is set to "now" and nothing is fetched, so a new trigger never replays
// the channel's history.
//
// Skipped: joins, topic changes and other subtyped system messages. Messages from bots are skipped unless the
// node sets includeBots. Thread replies are not in conversations.history, so only top-level messages (and
// thread replies that were also sent to the channel) fire.
//
// Slack answers most errors with HTTP 200 and { ok: false, error }, so the body is checked as well as the status.
// If more than MAX_PAGES * PAGE_SIZE messages arrive between two polls the oldest of them are not seen; that
// is far above any real channel's rate for one polling interval.
//
// Payload never carries tokens.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { EVENT_TRIGGER_MAX_EVENTS_PER_POLL } from '../helpers'
import { throwForProviderStatus } from './shared'

const SLACK_BASE = 'https://slack.com/api'
const PAGE_SIZE = 200
const MAX_PAGES = 5
const MAX_TEXT_CHARS = 4_000
const CHANNEL_ID = /^[CGD][A-Z0-9]{8,}$/
const SLACK_TS = /^\d{10}\.\d{6}$/

export interface SlackCursor {
  lastTs: string
}

export const isSlackChannelId = (value: unknown): value is string => typeof value === 'string' && CHANNEL_ID.test(value.trim())

/** Slack timestamps order as numbers; compare them as integers of microseconds to avoid float error. */
const tsValue = (ts: string): bigint => BigInt(ts.replace('.', ''))

/** A Slack timestamp for the given moment. */
export const slackTsNow = (now: Date = new Date()): string => {
  const ms = now.getTime()
  return `${Math.floor(ms / 1000)}.${String((ms % 1000) * 1000).padStart(6, '0')}`
}

/** Map a Slack { ok: false } error code to the right classified failure. Exported for tests. */
export function slackErrorToPollError(code: string): EventTriggerPollError {
  if (code === 'ratelimited') return new EventTriggerPollError('rate_limited', 'Slack rate limited the poll', 429)
  if (['invalid_auth', 'not_authed', 'account_inactive', 'token_revoked', 'token_expired'].includes(code)) {
    return new EventTriggerPollError('auth', `Slack rejected the credential (${code})`, 401)
  }
  if (code === 'missing_scope') {
    return new EventTriggerPollError('permanent', 'Slack credential is missing a scope the trigger needs (channels:history, groups:history, im:history or mpim:history for the channel type)')
  }
  if (code === 'channel_not_found' || code === 'not_in_channel') {
    return new EventTriggerPollError('permanent', 'Slack could not read the configured channel (is the bot invited to it?)')
  }
  if (code === 'fatal_error' || code === 'internal_error' || code === 'service_unavailable') {
    return new EventTriggerPollError('server', `Slack had a server problem (${code})`)
  }
  return new EventTriggerPollError('permanent', `Slack API error: ${code}`)
}

/** Parse conversations.history messages (any order) against the cursor. Exported for tests. */
export function parseSlackMessages(
  messages: unknown,
  channel: string,
  cursor: SlackCursor,
  options: { includeBots?: boolean } = {},
): { events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] } {
  const rows = Array.isArray(messages) ? (messages as Record<string, unknown>[]) : []
  const after = tsValue(cursor.lastTs)
  const seen = new Set<string>()
  const candidates: { ts: string; message: Record<string, unknown> }[] = []
  for (const raw of rows) {
    if (!raw || typeof raw !== 'object') continue
    const ts = typeof raw.ts === 'string' ? raw.ts : ''
    if (!SLACK_TS.test(ts) || seen.has(ts) || tsValue(ts) <= after) continue
    const subtype = typeof raw.subtype === 'string' ? raw.subtype : ''
    const isBot = subtype === 'bot_message' || typeof raw.bot_id === 'string'
    if (subtype && subtype !== 'thread_broadcast' && subtype !== 'bot_message' && subtype !== 'file_share') continue
    if (isBot && !options.includeBots) continue
    seen.add(ts)
    candidates.push({ ts, message: raw })
  }
  candidates.sort((a, b) => (tsValue(a.ts) < tsValue(b.ts) ? -1 : tsValue(a.ts) > tsValue(b.ts) ? 1 : 0))
  const events = candidates.slice(0, EVENT_TRIGGER_MAX_EVENTS_PER_POLL).map(({ ts, message }) => {
    const text = typeof message.text === 'string' ? message.text : ''
    const files = Array.isArray(message.files) ? message.files : []
    return {
      id: ts,
      payload: {
        id: ts,
        ts,
        text: text.length > MAX_TEXT_CHARS ? text.slice(0, MAX_TEXT_CHARS - 1) + '…' : text,
        user: typeof message.user === 'string' ? message.user : '',
        botId: typeof message.bot_id === 'string' ? message.bot_id : '',
        channel,
        threadTs: typeof message.thread_ts === 'string' ? message.thread_ts : '',
        subtype: typeof message.subtype === 'string' ? message.subtype : '',
        fileCount: files.length,
      },
      cursor: { lastTs: ts } as SlackCursor,
    }
  })
  return { events }
}

export const slackEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, config, cursor): Promise<EventTriggerPollResult> {
    const token = String(ctx.auth.botToken || ctx.auth.accessToken || '')
    if (!token) throw new EventTriggerPollError('auth', 'Slack credential has no bot token', 401)

    const channel = typeof config.channelId === 'string' ? config.channelId.trim() : ''
    if (!isSlackChannelId(channel)) {
      throw new EventTriggerPollError('permanent', 'Slack trigger needs a channel ID such as C0123456789 (open the node and set one)')
    }

    if (cursor === null || cursor === undefined) return { events: [], nextCursor: { lastTs: slackTsNow() } }
    const lastTs = typeof cursor === 'object' && cursor !== null ? (cursor as { lastTs?: unknown }).lastTs : undefined
    if (typeof lastTs !== 'string' || !SLACK_TS.test(lastTs)) {
      throw new EventTriggerPollError('permanent', 'Stored Slack cursor is unreadable; re-save the trigger to reset it')
    }

    const rows: unknown[] = []
    let pageCursor = ''
    for (let page = 0; page < MAX_PAGES; page++) {
      const url = `${SLACK_BASE}/conversations.history?channel=${encodeURIComponent(channel)}&oldest=${encodeURIComponent(lastTs)}&limit=${PAGE_SIZE}${pageCursor ? `&cursor=${encodeURIComponent(pageCursor)}` : ''}`
      const response = await fetchWithoutRedirects(url, {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        signal: ctx.signal ?? AbortSignal.timeout(20_000),
      })
      const body = await readBoundedJson<Record<string, unknown>>(response)
      throwForProviderStatus('Slack', response, body)
      if (!body || body.ok !== true) throw slackErrorToPollError(typeof body?.error === 'string' ? body.error : 'unknown_error')
      if (Array.isArray(body.messages)) rows.push(...body.messages)
      const meta = body.response_metadata && typeof body.response_metadata === 'object' ? (body.response_metadata as Record<string, unknown>) : {}
      pageCursor = body.has_more === true && typeof meta.next_cursor === 'string' ? meta.next_cursor : ''
      if (!pageCursor) break
    }

    const { events } = parseSlackMessages(rows, channel, { lastTs }, { includeBots: config.includeBots === true })
    // Nothing deliverable: still move past skipped system messages so they are not re-read forever.
    if (events.length === 0) {
      const newest = (rows as Array<{ ts?: unknown }>)
        .map(r => (typeof r?.ts === 'string' && SLACK_TS.test(r.ts) ? r.ts : ''))
        .filter(Boolean)
        .sort((a, b) => (tsValue(a) < tsValue(b) ? 1 : -1))[0]
      return { events, nextCursor: { lastTs: newest && tsValue(newest) > tsValue(lastTs) ? newest : lastTs } }
    }
    return { events, nextCursor: events[events.length - 1].cursor }
  },
}
