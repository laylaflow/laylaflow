// Customer.io "new event" event trigger provider.
//
// GET /api/v1/events?limit=N returns events newest-first (Customer.io's
// default sort is by id desc). We use the event id (string) as the cursor;
// Customer.io event ids are unique so we reverse the page to deliver
// oldest-first and skip the id we have already seen. Auth is HTTP Basic
// with site_id as the username and api_key as the password.
//
// Baseline (cursor null): cursor at "now", nothing fires, no API call — a
// new trigger never replays the workspace's existing events.
//
// Payload: event id, event name, type, customer id, timestamp. Never
// carries the Customer.io site_id or api_key.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { EVENT_TRIGGER_MAX_EVENTS_PER_POLL } from '../helpers'
import { selectEventsAfterCursor, throwForProviderStatus } from './shared'

const CUSTOMER_IO_BASE = 'https://track.customer.io'
const MAX_NAME_CHARS = 200

export interface CustomerIoCursor {
  lastId: string
}

/** Parse a Customer.io events-list response against the cursor. Exported for tests. */
export function parseCustomerIoEventsResponse(
  body: unknown,
  cursor: CustomerIoCursor,
  limit = EVENT_TRIGGER_MAX_EVENTS_PER_POLL,
): { events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] } {
  const data = (body && typeof body === 'object' ? (body as Record<string, unknown>).events : null) as Record<string, unknown>[] | null
  if (!Array.isArray(data)) return { events: [] }
  const seen = new Set<string>()
  const candidates: { id: string; event: Record<string, unknown> }[] = []
  for (const raw of data) {
    if (!raw || typeof raw !== 'object') continue
    const event = raw as Record<string, unknown>
    const id = typeof event.id === 'string' ? event.id : (typeof event.id === 'number' ? String(event.id) : '')
    if (!id || seen.has(id)) continue
    candidates.push({ id, event })
  }
  // Customer.io returns newest-first; reverse to oldest-first.
  candidates.reverse()
  const batch = selectEventsAfterCursor(candidates, cursor.lastId, limit)
  const events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] = []
  for (const candidate of batch) {
    const event = candidate.event
    const truncate = (value: unknown): string => {
      if (typeof value !== 'string') return ''
      return value.length > MAX_NAME_CHARS ? value.slice(0, MAX_NAME_CHARS - 1) + '…' : value
    }
    events.push({
      id: candidate.id,
      payload: {
        id: candidate.id,
        eventName: truncate(event.name ?? event.event_name),
        type: truncate(event.type),
        customerId: typeof event.customer_id === 'string' ? event.customer_id : (typeof event.customer_id === 'number' ? String(event.customer_id) : ''),
        timestamp: typeof event.timestamp === 'number' ? event.timestamp : null,
        createdAt: typeof event.created_at === 'number' ? event.created_at : null,
      },
      cursor: { lastId: candidate.id },
    })
  }
  return { events }
}

export const customerIoEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, _config, cursor): Promise<EventTriggerPollResult> {
    const siteId = String(ctx.auth.siteId || ctx.auth.site_id || ctx.auth.username || '')
    const apiKey = String(ctx.auth.apiKey || ctx.auth.api_key || ctx.auth.password || '')
    if (!siteId || !apiKey) throw new EventTriggerPollError('auth', 'Customer.io credential needs a site_id and api_key', 401)

    const baseline = cursor === null || cursor === undefined

    const parsed = typeof cursor === 'object' && cursor !== null ? (cursor as { lastId?: unknown }) : {}
    const lastId = typeof parsed.lastId === 'string' ? parsed.lastId : ''

    const response = await fetchWithoutRedirects(`${CUSTOMER_IO_BASE}/api/v1/events?limit=${EVENT_TRIGGER_MAX_EVENTS_PER_POLL * 2}`, {
      method: 'GET',
      headers: { Authorization: 'Basic ' + Buffer.from(`${siteId}:${apiKey}`).toString('base64'), Accept: 'application/json' },
      signal: ctx.signal ?? AbortSignal.timeout(20_000),
    })
    const body = await readBoundedJson<unknown>(response)
    throwForProviderStatus('Customer.io', response, body, { notFoundIsPermanent: true })
    const { events } = parseCustomerIoEventsResponse(body, { lastId }, baseline ? Number.POSITIVE_INFINITY : undefined)
    if (baseline) {
      return { events: [], nextCursor: events.length > 0 ? events[events.length - 1].cursor : { lastId } }
    }
    const nextCursor = events.length > 0 ? events[events.length - 1].cursor : { lastId }
    return { events, nextCursor }
  },
}
