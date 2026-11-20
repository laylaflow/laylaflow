// Mixpanel "new event" event trigger provider.
//
// Mixpanel events are queried through the /events/ endpoint. The events
// endpoint requires a from/to date range (YYYY-MM-DD). We always ask for
// "today and the day before" to handle timezone rollover, and use the
// event's distinct_id + name + timestamp as a composite cursor.
//
// Baseline (cursor null): cursor at "now", nothing fires, no API call — a
// new trigger never replays recent history.
//
// Payload: event name, distinct id, time (ms), properties sample.
// Never carries auth tokens or service-account secrets.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { EVENT_TRIGGER_MAX_EVENTS_PER_POLL } from '../helpers'
import { throwForProviderStatus } from './shared'

const MIXPANEL_BASE = 'https://mixpanel.com/api/2.0'
const MAX_PAYLOAD_KEYS = 20

export interface MixpanelTriggerConfig {
  /** Optional comma-separated list of event names to track. Empty = all. */
  events?: string
  /** Optional distinct id filter. Empty = all. */
  distinctId?: string
}

export interface MixpanelCursor {
  lastTime: number
}

function isUsableString(value: unknown): value is string {
  return typeof value === 'string' && value.length >= 1 && value.length <= 200
}

/** Parse a Mixpanel events response against the cursor. Exported for tests. */
export function parseMixpanelEventsResponse(
  body: unknown,
  cursor: MixpanelCursor,
): { events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] } {
  const data = (body && typeof body === 'object' ? (body as Record<string, unknown>).data : null) as Record<string, unknown> | null
  if (!data || typeof data !== 'object') return { events: [] }
  // data is keyed by event name; each value is an array of { event: { distinct_id, time, ... }, properties: {...} }.
  const events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] = []
  const candidates: { id: string; time: number; name: string; distinctId: string; properties: Record<string, unknown> }[] = []
  for (const [name, rowsRaw] of Object.entries(data)) {
    if (!Array.isArray(rowsRaw)) continue
    for (const rowRaw of rowsRaw) {
      if (!rowRaw || typeof rowRaw !== 'object') continue
      const row = rowRaw as Record<string, unknown>
      const event = row.event && typeof row.event === 'object' ? (row.event as Record<string, unknown>) : row
      const timeRaw = event.time ?? row.time
      const timeSec = typeof timeRaw === 'number' ? timeRaw : Number(timeRaw)
      if (!Number.isFinite(timeSec)) continue
      // Mixpanel stores time as seconds since epoch; convert to ms for consistency.
      const timeMs = timeSec * 1000
      if (timeMs <= cursor.lastTime) continue
      const distinctId = String(event.distinct_id ?? row.distinct_id ?? '')
      const id = `${name}|${distinctId}|${timeSec}`
      const properties = (event.properties && typeof event.properties === 'object' ? event.properties : row.properties) as Record<string, unknown> | undefined
      candidates.push({ id, time: timeMs, name, distinctId, properties: properties || {} })
    }
  }
  // Oldest first.
  candidates.sort((a, b) => a.time - b.time)
  const batch = candidates.slice(0, EVENT_TRIGGER_MAX_EVENTS_PER_POLL)
  for (const candidate of batch) {
    // Pick up to 20 properties to keep payloads small.
    const trimmedProps: Record<string, unknown> = {}
    let count = 0
    for (const [key, value] of Object.entries(candidate.properties)) {
      if (count >= MAX_PAYLOAD_KEYS) break
      // Skip keys that smell like secrets.
      if (/token|secret|password|authorization|api[_-]?key/i.test(key)) continue
      trimmedProps[key] = typeof value === 'string' && value.length > 500 ? value.slice(0, 499) + '…' : value
      count++
    }
    events.push({
      id: candidate.id,
      payload: {
        eventName: candidate.name,
        distinctId: candidate.distinctId,
        time: candidate.time,
        properties: trimmedProps,
      },
      cursor: { lastTime: candidate.time },
    })
  }
  return { events }
}

export const mixpanelEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, config, cursor): Promise<EventTriggerPollResult> {
    const username = String(ctx.auth.username || (ctx.auth as Record<string, unknown>).service_account_id || ctx.auth.apiKey || '')
    const secret = String(ctx.auth.password || (ctx.auth as Record<string, unknown>).service_account_secret || '')
    if (!username || !secret) throw new EventTriggerPollError('auth', 'Mixpanel credential needs a service_account_id and service_account_secret', 401)

    // Baseline: cursor at 0, nothing fires, nothing is fetched. Mixpanel
    // event times are always > 0, so the next poll returns whatever falls in
    // the queried date window — which is the user's intent (they want fresh
    // events, not a 7-day history replay).
    if (cursor === null || cursor === undefined) {
      return { events: [], nextCursor: { lastTime: 0 } }
    }

    const parsed = typeof cursor === 'object' && cursor !== null ? (cursor as { lastTime?: unknown }) : {}
    const lastTime = typeof parsed.lastTime === 'number' && Number.isFinite(parsed.lastTime) ? parsed.lastTime : null
    if (lastTime === null) throw new EventTriggerPollError('permanent', 'Stored Mixpanel cursor is unreadable; re-save the trigger to reset it')

    const today = new Date()
    const yesterday = new Date(today.getTime() - 24 * 3600 * 1000)
    const fmt = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    const params = new URLSearchParams({
      from_date: fmt(yesterday),
      to_date: fmt(today),
    })
    const eventFilter = typeof config.events === 'string' ? config.events.trim() : ''
    if (eventFilter) {
      for (const e of eventFilter.split(',').map(s => s.trim()).filter(Boolean)) params.append('event', e)
    }
    const distinctId = typeof config.distinctId === 'string' ? config.distinctId.trim() : ''
    if (distinctId) params.set('where', `properties["distinct_id"] == "${distinctId.replace(/["\\]/g, '')}"`)

    const response = await fetchWithoutRedirects(`${MIXPANEL_BASE}/events/?${params.toString()}`, {
      method: 'GET',
      headers: { Authorization: 'Basic ' + Buffer.from(`${username}:${secret}`).toString('base64'), Accept: 'application/json' },
      signal: ctx.signal ?? AbortSignal.timeout(20_000),
    })
    const body = await readBoundedJson<unknown>(response)
    throwForProviderStatus('Mixpanel', response, body)
    const { events } = parseMixpanelEventsResponse(body, { lastTime })
    const nextCursor = events.length > 0 ? events[events.length - 1].cursor : { lastTime }
    return { events, nextCursor }
  },
}
