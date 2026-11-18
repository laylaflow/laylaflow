// Gmail "new email" event trigger provider.
//
// users.messages.list with the node's q/labelIds, newest first (the API's only
// ordering). The scan window is one bounded page (100); new events are the
// entries after the cursor; at most 25 (the framework cap) are delivered,
// oldest first, so the cursor always advances over exactly the delivered
// prefix. Cursor = { at: last-seen internalDate (ms), ids: ids delivered at
// that exact millisecond } — the id set disambiguates same-millisecond ties.
//
// Baseline (cursor null): record "now" and fire nothing — a new trigger never
// replays old history. No API call is needed to know where "now" is.
//
// Payloads are explicit whitelisted fields only (id, threadId, from, to,
// subject, snippet, date, labels) — no body by default, never auth material.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { clampPageSize } from '@/services/connectors/pagination'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { EVENT_TRIGGER_MAX_EVENTS_PER_POLL } from '../helpers'

const GMAIL_BASE = 'https://gmail.googleapis.com/gmail/v1/users/me/messages'
const SCAN_PAGE_SIZE = 100

export interface GmailTriggerConfig {
  query?: string
  label?: string
}

/** Parse the list response against a cursor. Exported for fixture tests — no network here. */
export function parseGmailListResponse(
  body: unknown,
  cursor: { at: number; ids: string[] },
): { events: { id: string; payload: Record<string, unknown>; cursor: unknown }[]; notice?: string } {
  const rows = Array.isArray((body as { messages?: unknown })?.messages) ? (body as { messages: Record<string, unknown>[] }).messages : []
  const seen = new Set(cursor.ids)

  const candidates: { id: string; dateMs: number; message: Record<string, unknown> }[] = []
  for (const raw of rows) {
    if (!raw || typeof raw !== 'object') continue
    const message = raw as Record<string, unknown>
    const id = typeof message.id === 'string' ? message.id : ''
    if (!id) continue
    const dateMs = typeof message.internalDate === 'string' && /^\d+$/.test(message.internalDate)
      ? Number(message.internalDate)
      : null
    if (dateMs === null) continue
    const isNew = dateMs > cursor.at || (dateMs === cursor.at && !seen.has(id))
    if (isNew) candidates.push({ id, dateMs, message })
  }

  // Gmail lists newest first; chronological delivery walks the window backwards.
  candidates.sort((a, b) => a.dateMs - b.dateMs || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  const batch = candidates.slice(0, EVENT_TRIGGER_MAX_EVENTS_PER_POLL)

  const events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] = []
  const deliveredAt = new Map<number, Set<string>>()
  for (const candidate of batch) {
    let idsAtDate = deliveredAt.get(candidate.dateMs)
    if (!idsAtDate) {
      idsAtDate = new Set(candidate.dateMs === cursor.at ? new Set(cursor.ids) : [])
      deliveredAt.set(candidate.dateMs, idsAtDate)
    }
    idsAtDate.add(candidate.id)
    const headers = Array.isArray(candidate.message.payload && (candidate.message.payload as Record<string, unknown>).headers)
      ? ((candidate.message.payload as Record<string, unknown>).headers as Record<string, unknown>[])
      : []
    const headerValue = (name: string) => {
      const found = headers.find(h => typeof h?.name === 'string' && h.name.toLowerCase() === name.toLowerCase())
      return found && typeof found.value === 'string' ? found.value : ''
    }
    const labels = Array.isArray(candidate.message.labelIds) ? candidate.message.labelIds.map(l => String(l)) : []
    events.push({
      id: candidate.id,
      payload: {
        id: candidate.id,
        threadId: typeof candidate.message.threadId === 'string' ? candidate.message.threadId : '',
        from: headerValue('From'),
        to: headerValue('To'),
        subject: headerValue('Subject'),
        snippet: typeof candidate.message.snippet === 'string' ? candidate.message.snippet : '',
        date: new Date(candidate.dateMs).toISOString(),
        labels,
      },
      cursor: { at: candidate.dateMs, ids: [...idsAtDate] },
    })
  }

  return { events }
}

export const gmailEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, config, cursor): Promise<EventTriggerPollResult> {
    const token = ctx.auth.accessToken
    if (!token) throw new EventTriggerPollError('auth', 'Gmail credential has no access token', 401)

    // Baseline: cursor at "now", nothing fires, nothing is fetched.
    if (cursor === null || cursor === undefined) {
      return { events: [], nextCursor: { at: Date.now(), ids: [] } }
    }

    const parsed = typeof cursor === 'object' && cursor !== null
      ? (cursor as { at?: unknown; ids?: unknown })
      : {}
    const at = typeof parsed.at === 'number' && Number.isFinite(parsed.at) ? parsed.at : null
    if (at === null) throw new EventTriggerPollError('permanent', 'Stored Gmail cursor is unreadable; re-save the trigger to reset it')
    const ids = Array.isArray(parsed.ids) ? parsed.ids.filter((id): id is string => typeof id === 'string') : []

    const params = new URLSearchParams({ maxResults: String(clampPageSize(SCAN_PAGE_SIZE, { fallback: 100, max: 500 })) })
    const query = typeof config.query === 'string' && config.query.trim() ? config.query.trim() : ''
    const label = typeof config.label === 'string' && config.label.trim() ? config.label.trim() : ''
    if (query) params.set('q', query)
    if (label) params.set('labelIds', label)

    const response = await fetchWithoutRedirects(`${GMAIL_BASE}?${params.toString()}`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      signal: ctx.signal ?? AbortSignal.timeout(20_000),
    })
    const body = await readBoundedJson<unknown>(response)
    if (response.status === 401 || response.status === 403) {
      throw new EventTriggerPollError('auth', `Gmail rejected the credential (HTTP ${response.status})`, response.status)
    }
    if (response.status === 429) {
      const retryAfter = response.headers.get('retry-after')
      const wait = retryAfter ? ` Retry after ${retryAfter}s.` : ''
      throw new EventTriggerPollError('rate_limited', `Gmail rate limited the poll (HTTP 429).${wait}`, 429)
    }
    if (response.status >= 500) {
      throw new EventTriggerPollError('server', `Gmail server error (HTTP ${response.status})`, response.status)
    }
    if (!response.ok) {
      throw new EventTriggerPollError('permanent', `Gmail list failed (HTTP ${response.status})`, response.status)
    }

    const { events, notice } = parseGmailListResponse(body, { at, ids })
    const nextCursor = events.length > 0 ? events[events.length - 1].cursor : { at, ids }
    return { events, nextCursor, ...(notice ? { notice } : {}) }
  },
}
