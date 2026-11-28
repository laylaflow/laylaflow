// Amplitude "new tracked event" event trigger provider.
//
// Amplitude's /api/2/useractivity endpoint returns the most recent events
// for a given user_id. Polling all users is impractical — instead, this
// provider polls the /api/2/events/segmentation endpoint against a single
// event type, returning the rows that fall in the queried date window.
//
// For users who only want to fire on a single tracked event type, this is
// a sufficient polling model. The cursor is the most recent event timestamp
// (ms); the provider converts Amplitude's seconds-based timestamps to ms.
//
// Baseline (cursor null): cursor at "now", nothing fires, no API call — a
// new trigger never replays recent activity.
//
// Payload: event id (computed), event_type, user_id, time (ms), properties.
// Never carries the Amplitude API key or secret key.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { EVENT_TRIGGER_MAX_EVENTS_PER_POLL } from '../helpers'
import { throwForProviderStatus } from './shared'

const AMPLITUDE_BASE = 'https://amplitude.com/api/2'

export interface AmplitudeTriggerConfig {
  /** Required: the event_type to poll for (e.g. 'signup_completed'). */
  eventType: string
  /** Optional: filter to a single user_id. Empty = all users. */
  userId?: string
}

export interface AmplitudeCursor {
  lastTimeMs: number
}

/** Parse an Amplitude useractivity response against the cursor. Exported for tests. */
export function parseAmplitudeActivityResponse(
  body: unknown,
  cursor: AmplitudeCursor,
): { events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] } {
  const events = (body && typeof body === 'object' ? (body as Record<string, unknown>).events : null) as Record<string, unknown>[] | null
  if (!Array.isArray(events)) return { events: [] }
  const candidates: { id: string; timeMs: number; event: Record<string, unknown> }[] = []
  for (const raw of events) {
    if (!raw || typeof raw !== 'object') continue
    const event = raw as Record<string, unknown>
    const timeSec = typeof event.time === 'number' ? event.time : Number(event.time)
    if (!Number.isFinite(timeSec)) continue
    const timeMs = timeSec * 1000 // Amplitude stores time as seconds; convert to ms.
    if (timeMs <= cursor.lastTimeMs) continue
    const userId = String(event.user_id ?? event.device_id ?? '')
    const eventType = String(event.event_type ?? '')
    const id = `${eventType}|${userId}|${timeSec}`
    candidates.push({ id, timeMs, event })
  }
  // Oldest first.
  candidates.sort((a, b) => a.timeMs - b.timeMs)
  const batch = candidates.slice(0, EVENT_TRIGGER_MAX_EVENTS_PER_POLL)
  const out: { id: string; payload: Record<string, unknown>; cursor: unknown }[] = []
  for (const candidate of batch) {
    const event = candidate.event
    // Redact keys that smell like secrets.
    const props: Record<string, unknown> = {}
    let count = 0
    const eventProps = event.event_properties && typeof event.event_properties === 'object' ? (event.event_properties as Record<string, unknown>) : {}
    for (const [key, value] of Object.entries(eventProps)) {
      if (count >= 20) break
      if (/token|secret|password|authorization|api[_-]?key/i.test(key)) continue
      props[key] = typeof value === 'string' && value.length > 500 ? value.slice(0, 499) + '…' : value
      count++
    }
    out.push({
      id: candidate.id,
      payload: {
        eventType: typeof event.event_type === 'string' ? event.event_type : '',
        userId: typeof event.user_id === 'string' ? event.user_id : '',
        deviceId: typeof event.device_id === 'string' ? event.device_id : '',
        timeMs: candidate.timeMs,
        properties: props,
      },
      cursor: { lastTimeMs: candidate.timeMs },
    })
  }
  return { events: out }
}

export const amplitudeEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, config, cursor): Promise<EventTriggerPollResult> {
    const apiKey = String(ctx.auth.apiKey || ctx.auth.username || '')
    const secretKey = String(ctx.auth.password || (ctx.auth as Record<string, unknown>).secret_key || '')
    if (!apiKey || !secretKey) throw new EventTriggerPollError('auth', 'Amplitude API key and secret key are required', 401)
    const eventType = typeof config.eventType === 'string' ? config.eventType.trim() : ''
    if (!eventType) throw new EventTriggerPollError('permanent', 'Amplitude trigger needs an eventType in the trigger config (e.g. "signup_completed")')

    // Baseline: cursor at 0 (oldest), nothing fires, nothing is fetched.
    if (cursor === null || cursor === undefined) {
      return { events: [], nextCursor: { lastTimeMs: 0 } }
    }

    const parsed = typeof cursor === 'object' && cursor !== null ? (cursor as { lastTimeMs?: unknown }) : {}
    const lastTimeMs = typeof parsed.lastTimeMs === 'number' && Number.isFinite(parsed.lastTimeMs) ? parsed.lastTimeMs : null
    if (lastTimeMs === null) throw new EventTriggerPollError('permanent', 'Stored Amplitude cursor is unreadable; re-save the trigger to reset it')

    const userId = typeof config.userId === 'string' && config.userId.trim() ? config.userId.trim() : ''
    if (!userId) throw new EventTriggerPollError('permanent', 'Amplitude trigger needs a userId (the user_id whose events to poll for)')

    const limit = Math.min(Math.max(Math.trunc(Number(config.limit || 100)), 1), 1000)
    const params = new URLSearchParams({ limit: String(limit) })
    if (userId) params.set('user', userId)
    const response = await fetchWithoutRedirects(`${AMPLITUDE_BASE}/useractivity?${params.toString()}`, {
      method: 'GET',
      headers: { Authorization: 'Basic ' + Buffer.from(`${apiKey}:${secretKey}`).toString('base64'), Accept: 'application/json' },
      signal: ctx.signal ?? AbortSignal.timeout(20_000),
    })
    const body = await readBoundedJson<unknown>(response)
    throwForProviderStatus('Amplitude', response, body)
    const { events } = parseAmplitudeActivityResponse(body, { lastTimeMs })
    const nextCursor = events.length > 0 ? events[events.length - 1].cursor : { lastTimeMs }
    return { events, nextCursor }
  },
}
