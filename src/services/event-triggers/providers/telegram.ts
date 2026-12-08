// Telegram "new bot message" event trigger provider.
//
// Telegram bots can poll for incoming messages via the long-polling
// getUpdates endpoint. We poll short-poll mode (timeout=0) inside the poller's
// own timeout budget, and use the `offset` cursor parameter to acknowledge
// messages: after a batch is delivered, offset = last_update_id + 1 marks
// those updates as read so Telegram never re-sends them.
//
// Baseline (cursor null): cursor at 0, getUpdates returns whatever is
// already queued (last bot restart), the offset advances past them and
// nothing fires. From then on only genuinely new messages fire.
//
// Payload: update_id, message text, chat id, from user, chat type, date.
// Never carries bot tokens.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { EVENT_TRIGGER_MAX_EVENTS_PER_POLL } from '../helpers'
import { throwForProviderStatus } from './shared'

const TELEGRAM_BASE = 'https://api.telegram.org'
const MAX_BODY_CHARS = 4_000

export interface TelegramTriggerConfig {
  /** Optional filter — only fire on messages from these chat_ids (comma-separated). */
  chatIds?: string
}

export interface TelegramCursor {
  offset: number
}

function isUpdateForMessage(update: Record<string, unknown>): boolean {
  return 'message' in update && typeof update.message === 'object' && update.message !== null
}

/** Parse a getUpdates response against the cursor. Exported for tests — no network here. */
export function parseTelegramUpdatesResponse(
  body: unknown,
  cursor: TelegramCursor,
): { events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] } {
  // Telegram wraps responses in { ok: true, result: [...] }. The poller sometimes feeds the raw result array.
  const rowsRaw = (body && typeof body === 'object' && 'result' in (body as Record<string, unknown>))
    ? (body as Record<string, unknown>).result
    : body
  const rows = Array.isArray(rowsRaw) ? (rowsRaw as Record<string, unknown>[]) : []
  const candidates: { id: string; updateId: number; message: Record<string, unknown>; date: number }[] = []
  for (const raw of rows) {
    if (!raw || typeof raw !== 'object') continue
    const update = raw as Record<string, unknown>
    const updateId = typeof update.update_id === 'number' ? update.update_id : Number(update.update_id)
    if (!Number.isFinite(updateId)) continue
    if (!isUpdateForMessage(update)) continue
    const message = update.message as Record<string, unknown>
    const date = typeof message.date === 'number' ? message.date * 1000 : NaN
    if (!Number.isFinite(date)) continue
    // Only messages with an offset AFTER our cursor fire (offset 0 = baseline passes everything on first poll).
    if (updateId <= cursor.offset) continue
    candidates.push({ id: String(updateId), updateId, message, date })
  }
  // Oldest first: chronological delivery, one cursor write per event.
  candidates.sort((a, b) => a.updateId - b.updateId)
  const batch = candidates.slice(0, EVENT_TRIGGER_MAX_EVENTS_PER_POLL)
  const events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] = []
  for (const candidate of batch) {
    const msg = candidate.message
    const from = msg.from && typeof msg.from === 'object' ? (msg.from as Record<string, unknown>) : {}
    const chat = msg.chat && typeof msg.chat === 'object' ? (msg.chat as Record<string, unknown>) : {}
    const text = typeof msg.text === 'string' ? msg.text : ''
    events.push({
      id: candidate.id,
      payload: {
        updateId: candidate.updateId,
        text: text.length > MAX_BODY_CHARS ? text.slice(0, MAX_BODY_CHARS - 1) + '…' : text,
        chatId: typeof chat.id === 'string' || typeof chat.id === 'number' ? String(chat.id) : '',
        chatType: typeof chat.type === 'string' ? chat.type : '',
        chatTitle: typeof chat.title === 'string' ? chat.title : '',
        fromId: typeof from.id === 'string' || typeof from.id === 'number' ? String(from.id) : '',
        fromUsername: typeof from.username === 'string' ? from.username : '',
        fromFirstName: typeof from.first_name === 'string' ? from.first_name : '',
        date: candidate.date,
      },
      // Telegram acknowledges updates by setting offset to update_id + 1.
      cursor: { offset: candidate.updateId + 1 },
    })
  }
  return { events }
}

export const telegramEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, config, cursor): Promise<EventTriggerPollResult> {
    const token = String(ctx.auth.botToken || ctx.auth.apiKey || '')
    if (!token) throw new EventTriggerPollError('auth', 'Telegram credential has no bot token', 401)

    // Parse the chat filter (optional)
    const chatFilter = typeof config.chatIds === 'string' ? config.chatIds : ''
    const filterSet = new Set(
      chatFilter
        .split(',')
        .map(s => s.trim())
        .filter(s => s.length > 0),
    )

    // Baseline: cursor at 0; the first poll returns any pending updates but
    // the offset advances past them, so on the next poll only new ones fire.
    if (cursor === null || cursor === undefined) {
      // Issue a baseline getUpdates that acknowledges everything currently queued.
      const response = await fetchWithoutRedirects(`${TELEGRAM_BASE}/bot${encodeURIComponent(token)}/getUpdates?offset=-1&timeout=0`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: ctx.signal ?? AbortSignal.timeout(20_000),
      })
      const body = await readBoundedJson<unknown>(response)
      throwForProviderStatus('Telegram', response, body)
      const result = (body as Record<string, unknown>).result
      const updates = Array.isArray(result) ? (result as Record<string, unknown>[]) : []
      const maxUpdateId = updates.reduce((max: number, u) => {
        const id = typeof u.update_id === 'number' ? u.update_id : Number(u.update_id)
        return Number.isFinite(id) && id > max ? id : max
      }, 0)
      return { events: [], nextCursor: { offset: maxUpdateId > 0 ? maxUpdateId + 1 : 0 } }
    }

    const parsed = typeof cursor === 'object' && cursor !== null ? (cursor as { offset?: unknown }) : {}
    const offset = typeof parsed.offset === 'number' && Number.isFinite(parsed.offset) ? parsed.offset : null
    if (offset === null) throw new EventTriggerPollError('permanent', 'Stored Telegram cursor is unreadable; re-save the trigger to reset it')

    const response = await fetchWithoutRedirects(`${TELEGRAM_BASE}/bot${encodeURIComponent(token)}/getUpdates?offset=${offset}&timeout=0&limit=100`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: ctx.signal ?? AbortSignal.timeout(20_000),
    })
    const body = await readBoundedJson<unknown>(response)
    throwForProviderStatus('Telegram', response, body)
    const { events } = parseTelegramUpdatesResponse(body, { offset })

    // Apply the optional chat filter on the resolved events.
    const filtered = filterSet.size > 0 ? events.filter(e => filterSet.has(String(e.payload.chatId))) : events
    const nextCursor = filtered.length > 0 ? filtered[filtered.length - 1].cursor : { offset }
    return { events: filtered, nextCursor }
  },
}
