// Eventbrite "new attendee" event trigger provider.
//
// GET https://www.eventbriteapi.com/v3/events/{eventId}/attendees/?changed_since={ISO}&continuation={token}
// Config: `eventId` (the numeric id in the event's URL). The private API token is the credential's API key.
// `changed_since` returns every attendee created OR changed, so the trigger keeps those whose `created` time is at or
// after the cursor, deduped by attendee id; cancelled and refunded attendees are skipped. Pages (max 3) with the
// continuation token.
//
// Payload: attendee id, order id, event id, status, ticket class, email, name, created time.
// Baseline (cursor null): cursor at "now", nothing fires, no API call.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { throwForProviderStatus } from './shared'
import { parseWindowCursor, pickFresh, startWindowCursor, str, toMs, type WindowCursor } from './window-cursor'

const MAX_PAGES = 3
export const EVENTBRITE_EVENT_ID_PATTERN = /^\d{5,20}$/
const record = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' ? value as Record<string, unknown> : {})

/** New attendees from an Eventbrite attendee list. Exported for tests. */
export function parseEventbriteAttendees(body: unknown, cursor: WindowCursor) {
  const list = record(body).attendees
  const rows = (Array.isArray(list) ? list as Record<string, unknown>[] : []).filter(row => { const item = record(row); return item.cancelled !== true && item.refunded !== true })
  return pickFresh(rows, cursor, row => toMs(row.created), row => (typeof row.id === 'string' && row.id ? row.id : null), row => {
    const profile = record(row.profile)
    return {
      id: row.id, orderId: str(row.order_id), eventId: str(row.event_id), status: str(row.status), ticketClass: str(row.ticket_class_name),
      email: str(profile.email), name: str(profile.name), firstName: str(profile.first_name), lastName: str(profile.last_name), createdAt: str(row.created),
    }
  })
}

export const eventbriteEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, config, cursor): Promise<EventTriggerPollResult> {
    const token = String(ctx.auth.apiKey || ctx.auth.accessToken || '')
    if (!token) throw new EventTriggerPollError('auth', 'Eventbrite credential has no API token', 401)
    const eventId = typeof config.eventId === 'string' ? config.eventId.trim() : ''
    if (!EVENTBRITE_EVENT_ID_PATTERN.test(eventId)) throw new EventTriggerPollError('permanent', 'Eventbrite trigger needs an eventId (the number in the event\'s URL).')
    if (cursor === null || cursor === undefined) return { events: [], nextCursor: startWindowCursor() }
    const state = parseWindowCursor(cursor)
    const changedSince = new Date(Math.max(0, state.since - 60_000)).toISOString().replace(/\.\d{3}Z$/, 'Z')

    const rows: unknown[] = []
    let continuation = ''
    for (let page = 0; page < MAX_PAGES; page++) {
      const params = new URLSearchParams({ changed_since: changedSince })
      if (continuation) params.set('continuation', continuation)
      const response = await fetchWithoutRedirects(`https://www.eventbriteapi.com/v3/events/${eventId}/attendees/?${params.toString()}`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        signal: ctx.signal ?? AbortSignal.timeout(20_000),
      })
      const body = await readBoundedJson<unknown>(response)
      if (response.status === 404) throw new EventTriggerPollError('permanent', 'Eventbrite event not found. Check the eventId and that the token can see it.', 404)
      throwForProviderStatus('Eventbrite', response, body)
      if (Array.isArray(record(body).attendees)) rows.push(...record(body).attendees as unknown[])
      const pagination = record(record(body).pagination)
      continuation = pagination.has_more_items === true && typeof pagination.continuation === 'string' ? pagination.continuation : ''
      if (!continuation) break
    }
    const events = parseEventbriteAttendees({ attendees: rows }, state)
    return { events, nextCursor: events.length > 0 ? events[events.length - 1].cursor : state }
  },
}
