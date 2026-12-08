// Discord "new channel message" event trigger provider.
//
// GET /channels/{channelId}/messages?limit=100 returns the most recent 100
// messages, newest first. We poll it on the poller's cadence and use the
// last seen message id as the cursor. We page backward only as far as needed
// to reach already-seen messages or the per-poll batch cap.
//
// Baseline (cursor null): cursor at "now", nothing fires, no API call — a
// new trigger never replays the channel's existing messages.
//
// Payload: id, content, author id/username, channel id, timestamp, attachments count.
// Never carries bot tokens.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { EVENT_TRIGGER_MAX_EVENTS_PER_POLL } from '../helpers'
import { throwForProviderStatus } from './shared'

const DISCORD_BASE = 'https://discord.com/api/v10'
const SCAN_PAGE_SIZE = 100
const MAX_PAGES = 3
const MAX_CONTENT_CHARS = 4_000

export interface DiscordTriggerConfig {
  channelId: string
}

export interface DiscordCursor {
  lastId: string
}

function isSnowflake(value: unknown): value is string {
  return typeof value === 'string' && /^\d{17,20}$/.test(value)
}

/** Parse a list-messages response (newest first) against the cursor. Exported for tests. */
export function parseDiscordMessagesResponse(
  body: unknown,
  cursor: DiscordCursor,
): { events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] } {
  const rows = Array.isArray(body) ? (body as Record<string, unknown>[]) : []
  const seen = new Set<string>([cursor.lastId])
  const candidates: { id: string; ts: number; message: Record<string, unknown> }[] = []
  for (const raw of rows) {
    if (!raw || typeof raw !== 'object') continue
    const message = raw as Record<string, unknown>
    const id = typeof message.id === 'string' ? message.id : String(message.id)
    if (!isSnowflake(id)) continue
    if (seen.has(id)) continue
    const tsRaw = typeof message.timestamp === 'string' ? Date.parse(message.timestamp) : NaN
    if (!Number.isFinite(tsRaw)) continue
    // Only messages NEWER than the cursor fire (compare ids as snowflakes — they sort chronologically).
    if (cursor.lastId && BigInt(id) <= BigInt(cursor.lastId)) continue
    candidates.push({ id, ts: tsRaw, message })
  }
  // Oldest first: chronological delivery, one cursor write per event.
  candidates.sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : BigInt(a.id) > BigInt(b.id) ? 1 : 0))
  const batch = candidates.slice(0, EVENT_TRIGGER_MAX_EVENTS_PER_POLL)
  const events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] = []
  for (const candidate of batch) {
    const msg = candidate.message
    const author = msg.author && typeof msg.author === 'object' ? (msg.author as Record<string, unknown>) : {}
    const content = typeof msg.content === 'string' ? msg.content : ''
    const attachments = Array.isArray(msg.attachments) ? msg.attachments : []
    events.push({
      id: candidate.id,
      payload: {
        id: candidate.id,
        content: content.length > MAX_CONTENT_CHARS ? content.slice(0, MAX_CONTENT_CHARS - 1) + '…' : content,
        authorId: typeof author.id === 'string' ? author.id : '',
        authorUsername: typeof author.username === 'string' ? author.username : '',
        authorIsBot: Boolean(author.bot),
        channelId: typeof msg.channel_id === 'string' ? msg.channel_id : '',
        timestamp: candidate.ts,
        attachmentCount: attachments.length,
      },
      cursor: { lastId: candidate.id },
    })
  }
  return { events }
}

export const discordEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, config, cursor): Promise<EventTriggerPollResult> {
    const token = String(ctx.auth.botToken || ctx.auth.apiKey || '')
    if (!token) throw new EventTriggerPollError('auth', 'Discord credential has no bot token', 401)

    const channelId = typeof config.channelId === 'string' ? config.channelId.trim() : ''
    if (!channelId || !isSnowflake(channelId)) {
      throw new EventTriggerPollError('permanent', 'Discord trigger needs a valid channel_id (open the node and pick one)')
    }

    // Baseline: cursor at "0", nothing fires, nothing is fetched. Discord
    // snowflakes are always > 0, so the next poll returns anything currently
    // in the channel — which is the user's intent (they want fresh activity,
    // not historical replay). The cursor advances past each delivered id.
    if (cursor === null || cursor === undefined) {
      return { events: [], nextCursor: { lastId: '0' } }
    }

    const parsed = typeof cursor === 'object' && cursor !== null ? (cursor as { lastId?: unknown }) : {}
    // lastId can be '0' (the baseline sentinel) or any 17-20 digit snowflake.
    const lastId = typeof parsed.lastId === 'string' && parsed.lastId ? parsed.lastId : ''
    if (!lastId && lastId !== '0') throw new EventTriggerPollError('permanent', 'Stored Discord cursor is unreadable; re-save the trigger to reset it')

    const rows: unknown[] = []
    let before = lastId
    for (let page = 0; page < MAX_PAGES; page++) {
      const response = await fetchWithoutRedirects(`${DISCORD_BASE}/channels/${encodeURIComponent(channelId)}/messages?limit=${SCAN_PAGE_SIZE}&after=${encodeURIComponent(before)}`, {
        method: 'GET',
        headers: { Authorization: `Bot ${token}`, Accept: 'application/json' },
        signal: ctx.signal ?? AbortSignal.timeout(20_000),
      })
      const body = await readBoundedJson<unknown>(response)
      throwForProviderStatus('Discord', response, body, { notFoundIsPermanent: true })
      const pageRows = Array.isArray(body) ? body : []
      rows.push(...pageRows)
      if (pageRows.length === 0 || pageRows.length < SCAN_PAGE_SIZE) break
      if (parseDiscordMessagesResponse(rows, { lastId }).events.length >= EVENT_TRIGGER_MAX_EVENTS_PER_POLL) break
      // For the next page, use the OLDEST id in this batch as the new "after" cursor.
      const oldestId = pageRows.reduce<bigint | null>((min, r) => {
        const id = (r as Record<string, unknown>).id
        if (typeof id !== 'string') return min
        const big = BigInt(id)
        return min === null || big < min ? big : min
      }, null)
      if (oldestId === null) break
      before = oldestId.toString()
    }
    const { events } = parseDiscordMessagesResponse(rows, { lastId })
    const nextCursor = events.length > 0 ? events[events.length - 1].cursor : { lastId }
    return { events, nextCursor }
  },
}
