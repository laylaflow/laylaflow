// Google Calendar "new or updated event" event trigger provider.
//
// events.list ordered by last-modified time (ascending) with updatedMin set to the cursor. The first page
// (up to 250 events) is scanned; at most the framework cap are delivered, oldest change first, so the cursor
// only advances over exactly the delivered prefix and the rest arrive on the next poll.
// Cursor = { updatedMin: ISO time, ids: event ids already delivered at exactly that modification time }.
// updatedMin is inclusive, so the id set stops the boundary event from firing twice.
//
// Baseline (cursor null): record "now" and fire nothing; a new trigger never replays the calendar.
//
// Fires for events created or changed (time, title, guests, ...). `isNew` is true when the event was created
// after the previous poll. Cancelled events are skipped unless includeCancelled is set, and then carry
// cancelled: true. Payloads are whitelisted fields only; never auth material.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { isCalendarId, mapCalendarEvent } from '@/services/google-calendar-event'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { EVENT_TRIGGER_MAX_EVENTS_PER_POLL } from '../helpers'
import { throwForProviderStatus } from './shared'

const CAL = 'https://www.googleapis.com/calendar/v3'
const PAGE_SIZE = 250

export interface CalendarCursor {
  updatedMin: string
  ids: string[]
}

/** Parse an events.list response against a cursor. Exported for fixture tests; no network here. */
export function parseCalendarEvents(
  items: unknown,
  calendarId: string,
  cursor: CalendarCursor,
  options: { includeCancelled?: boolean } = {},
): { events: { id: string; payload: Record<string, unknown>; cursor: unknown }[]; scannedNewest: string | null } {
  const rows = Array.isArray(items) ? (items as Record<string, unknown>[]) : []
  const min = Date.parse(cursor.updatedMin)
  const delivered = new Set(cursor.ids)
  const candidates: { id: string; updatedMs: number; updated: string; raw: Record<string, unknown> }[] = []
  let scannedNewest: string | null = null
  for (const raw of rows) {
    if (!raw || typeof raw !== 'object') continue
    const id = typeof raw.id === 'string' ? raw.id : ''
    const updated = typeof raw.updated === 'string' ? raw.updated : ''
    const updatedMs = Date.parse(updated)
    if (!id || !Number.isFinite(updatedMs)) continue
    if (updatedMs < min || (updatedMs === min && delivered.has(id))) continue
    if (scannedNewest === null || updatedMs > Date.parse(scannedNewest)) scannedNewest = updated
    if (raw.status === 'cancelled' && !options.includeCancelled) continue
    candidates.push({ id, updatedMs, updated, raw })
  }
  candidates.sort((a, b) => a.updatedMs - b.updatedMs || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  const batch = candidates.slice(0, EVENT_TRIGGER_MAX_EVENTS_PER_POLL)

  const events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] = []
  const idsAt = new Map<number, Set<string>>()
  for (const c of batch) {
    let ids = idsAt.get(c.updatedMs)
    if (!ids) {
      ids = new Set(c.updatedMs === min ? cursor.ids : [])
      idsAt.set(c.updatedMs, ids)
    }
    ids.add(c.id)
    const created = typeof c.raw.created === 'string' ? Date.parse(c.raw.created) : NaN
    events.push({
      // The id includes the modification time so a later change to the same event is a new delivery.
      id: `${c.id}@${c.updated}`,
      payload: {
        ...mapCalendarEvent(c.raw, calendarId),
        isNew: Number.isFinite(created) && created >= min,
        cancelled: c.raw.status === 'cancelled',
      },
      cursor: { updatedMin: c.updated, ids: [...ids] } as CalendarCursor,
    })
  }
  return { events, scannedNewest }
}

export const googleCalendarEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, config, cursor): Promise<EventTriggerPollResult> {
    const token = ctx.auth.accessToken
    if (!token) throw new EventTriggerPollError('auth', 'Google Calendar credential has no access token', 401)

    const calendarId = config.calendarId === undefined || config.calendarId === '' ? 'primary' : config.calendarId
    if (!isCalendarId(calendarId)) throw new EventTriggerPollError('permanent', 'Google Calendar trigger needs "primary" or a calendar ID')

    if (cursor === null || cursor === undefined) return { events: [], nextCursor: { updatedMin: new Date().toISOString(), ids: [] } }
    const parsed = typeof cursor === 'object' && cursor !== null ? (cursor as { updatedMin?: unknown; ids?: unknown }) : {}
    if (typeof parsed.updatedMin !== 'string' || !Number.isFinite(Date.parse(parsed.updatedMin))) {
      throw new EventTriggerPollError('permanent', 'Stored Google Calendar cursor is unreadable; re-save the trigger to reset it')
    }
    const current: CalendarCursor = { updatedMin: parsed.updatedMin, ids: Array.isArray(parsed.ids) ? parsed.ids.filter((i): i is string => typeof i === 'string') : [] }

    const params = new URLSearchParams({
      updatedMin: current.updatedMin,
      orderBy: 'updated',
      showDeleted: 'true',
      singleEvents: 'false',
      maxResults: String(PAGE_SIZE),
    })
    if (typeof config.query === 'string' && config.query.trim()) params.set('q', config.query.trim().slice(0, 500))

    const response = await fetchWithoutRedirects(`${CAL}/calendars/${encodeURIComponent(calendarId)}/events?${params.toString()}`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      signal: ctx.signal ?? AbortSignal.timeout(20_000),
    })
    const body = await readBoundedJson<Record<string, unknown>>(response)
    throwForProviderStatus('Google Calendar', response, body, { notFoundIsPermanent: true })

    const { events, scannedNewest } = parseCalendarEvents(body?.items, calendarId, current, { includeCancelled: config.includeCancelled === true })
    if (events.length > 0) return { events, nextCursor: events[events.length - 1].cursor }
    // Nothing deliverable (for example only cancelled events were skipped): move past them so they are not re-read.
    const hasMore = typeof body?.nextPageToken === 'string' && body.nextPageToken !== ''
    if (scannedNewest && !hasMore && Date.parse(scannedNewest) > Date.parse(current.updatedMin)) {
      return { events, nextCursor: { updatedMin: scannedNewest, ids: [] } satisfies CalendarCursor }
    }
    return { events, nextCursor: current }
  },
}
