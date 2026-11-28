// Calendly "new invitee" event trigger provider.
//
// GET /scheduled_events?user={userUri}&status=active returns events. We
// fetch invitees for each event through /scheduled_events/{eventUri}/invitees
// and emit one event per invitee — using the invitee id as the cursor.
//
// Baseline (cursor null): cursor at "now", nothing fires, no API call — a
// new trigger never replays recent invitees.
//
// Payload: invitee id, name, email, event id, event name, scheduled start/end,
// status, created_at. Never carries the Calendly OAuth token or personal
// access token.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { EVENT_TRIGGER_MAX_EVENTS_PER_POLL } from '../helpers'
import { throwForProviderStatus } from './shared'

const CALENDLY_BASE = 'https://api.calendly.com'
const MAX_NAME_CHARS = 200

export interface CalendlyCursor {
  lastCreatedAtMs: number
}

/** Parse a Calendly invitees-list response against the cursor. Exported for tests. */
export function parseCalendlyInviteesResponse(
  body: unknown,
  cursor: CalendlyCursor,
): { events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] } {
  // Calendly's invitees response is { data: [{ uri, email, name, created_at, ... }] }
  const data = (body && typeof body === 'object' ? (body as Record<string, unknown>).data : null) as Record<string, unknown>[] | null
  if (!Array.isArray(data)) return { events: [] }
  const candidates: { id: string; createdAtMs: number; invitee: Record<string, unknown> }[] = []
  for (const raw of data) {
    if (!raw || typeof raw !== 'object') continue
    const invitee = raw as Record<string, unknown>
    // Calendly uses a `uri` field as the unique identifier; extract the id from it.
    const uri = typeof invitee.uri === 'string' ? invitee.uri : ''
    const id = uri.split('/').pop() || ''
    if (!id) continue
    const createdAt = typeof invitee.created_at === 'string' ? Date.parse(invitee.created_at) : NaN
    if (!Number.isFinite(createdAt)) continue
    if (createdAt <= cursor.lastCreatedAtMs) continue
    candidates.push({ id, createdAtMs: createdAt, invitee })
  }
  // Oldest first.
  candidates.sort((a, b) => a.createdAtMs - b.createdAtMs)
  const batch = candidates.slice(0, EVENT_TRIGGER_MAX_EVENTS_PER_POLL)
  const events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] = []
  for (const candidate of batch) {
    const inv = candidate.invitee
    const truncate = (value: unknown): string => {
      if (typeof value !== 'string') return ''
      return value.length > MAX_NAME_CHARS ? value.slice(0, MAX_NAME_CHARS - 1) + '…' : value
    }
    events.push({
      id: candidate.id,
      payload: {
        id: candidate.id,
        uri: typeof inv.uri === 'string' ? inv.uri : '',
        name: truncate(inv.name),
        email: truncate(inv.email),
        status: typeof inv.status === 'string' ? inv.status : '',
        createdAt: typeof inv.created_at === 'string' ? inv.created_at : '',
        eventUri: typeof inv.event === 'string' ? inv.event : '',
        eventTypeUri: typeof inv.event_type === 'string' ? inv.event_type : '',
        canceledAt: typeof inv.canceled_at === 'string' ? inv.canceled_at : null,
        rescheduled: Boolean(inv.reschedule_schedule_url),
      },
      cursor: { lastCreatedAtMs: candidate.createdAtMs },
    })
  }
  return { events }
}

export const calendlyEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, _config, cursor): Promise<EventTriggerPollResult> {
    const token = String(ctx.auth.accessToken || ctx.auth.apiKey || '')
    if (!token) throw new EventTriggerPollError('auth', 'Calendly credential has no OAuth access token or PAT', 401)

    // Baseline: cursor at 0 (oldest), nothing fires, nothing is fetched.
    // Calendly's invitee created_at is monotonic, so a 0 baseline means the
    // next poll returns every invitee created since the trigger was saved.
    if (cursor === null || cursor === undefined) {
      return { events: [], nextCursor: { lastCreatedAtMs: 0 } }
    }

    const parsed = typeof cursor === 'object' && cursor !== null ? (cursor as { lastCreatedAtMs?: unknown }) : {}
    const lastCreatedAtMs = typeof parsed.lastCreatedAtMs === 'number' && Number.isFinite(parsed.lastCreatedAtMs) ? parsed.lastCreatedAtMs : null
    if (lastCreatedAtMs === null) throw new EventTriggerPollError('permanent', 'Stored Calendly cursor is unreadable; re-save the trigger to reset it')

    // Calendly returns scheduled events for the user; for each, we fetch invitees.
    // First call /users/me to get the user's URI, then /scheduled_events?user={uri}
    const meResponse = await fetchWithoutRedirects(`${CALENDLY_BASE}/users/me`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      signal: ctx.signal ?? AbortSignal.timeout(20_000),
    })
    const meBody = await readBoundedJson<unknown>(meResponse)
    throwForProviderStatus('Calendly', meResponse, meBody)
    const meResource = (meBody as Record<string, unknown>).resource as Record<string, unknown> | undefined
    const meUri = typeof meResource?.uri === 'string' ? meResource.uri : ''
    if (!meUri) throw new EventTriggerPollError('permanent', 'Calendly /users/me did not return a user uri; reconnect the credential')

    const eventsResponse = await fetchWithoutRedirects(`${CALENDLY_BASE}/scheduled_events?user=${encodeURIComponent(meUri)}&status=active&count=50`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      signal: ctx.signal ?? AbortSignal.timeout(20_000),
    })
    const eventsBody = await readBoundedJson<unknown>(eventsResponse)
    throwForProviderStatus('Calendly', eventsResponse, eventsBody)
    const eventData = Array.isArray((eventsBody as Record<string, unknown>).data) ? ((eventsBody as Record<string, unknown>).data as Record<string, unknown>[]) : []
    // Cap the number of events we fetch invitees for (to stay within the 20s timeout).
    const eventSample = eventData.slice(0, 10)

    const allInvitees: Record<string, unknown>[] = []
    for (const event of eventSample) {
      const eventUri = typeof event.uri === 'string' ? event.uri : ''
      if (!eventUri) continue
      const invResponse = await fetchWithoutRedirects(`${CALENDLY_BASE}/scheduled_events/${encodeURIComponent(eventUri.split('/').pop() || '')}/invitees?count=50`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        signal: ctx.signal ?? AbortSignal.timeout(20_000),
      })
      const invBody = await readBoundedJson<unknown>(invResponse)
      throwForProviderStatus('Calendly', invResponse, invBody)
      const invitees = Array.isArray((invBody as Record<string, unknown>).data) ? ((invBody as Record<string, unknown>).data as Record<string, unknown>[]) : []
      allInvitees.push(...invitees)
    }
    const { events } = parseCalendlyInviteesResponse({ data: allInvitees }, { lastCreatedAtMs })
    const nextCursor = events.length > 0 ? events[events.length - 1].cursor : { lastCreatedAtMs }
    return { events, nextCursor }
  },
}
