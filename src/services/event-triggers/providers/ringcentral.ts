// RingCentral "new call" event trigger provider.
//
// GET /restapi/v1.0/account/~/extension/~/call-log?perPage=N&view=Detailed
// returns call-log records newest-first (RingCentral's default sort is by
// startTime desc). We use the call record id (string) as the cursor —
// RingCentral record ids are unique; the API returns newest-first so we
// reverse the page to deliver oldest-first and skip the id we have
// already seen.
//
// Baseline (cursor null): cursor at "now", nothing fires, no API call — a
// new trigger never replays the extension's existing call-log records.
//
// Payload: record id, direction, type, result, start time, duration,
// from/to phone numbers. Never carries the RingCentral access token.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { EVENT_TRIGGER_MAX_EVENTS_PER_POLL } from '../helpers'
import { selectEventsAfterCursor, throwForProviderStatus } from './shared'

const RINGCENTRAL_BASE = 'https://platform.ringcentral.com'

export interface RingCentralCursor {
  lastId: string
}

/** Parse a RingCentral call-log response against the cursor. Exported for tests. */
export function parseRingCentralCallLogResponse(
  body: unknown,
  cursor: RingCentralCursor,
  limit = EVENT_TRIGGER_MAX_EVENTS_PER_POLL,
): { events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] } {
  const data = (body && typeof body === 'object' ? (body as Record<string, unknown>).records : null) as Record<string, unknown>[] | null
  if (!Array.isArray(data)) return { events: [] }
  const seen = new Set<string>()
  const candidates: { id: string; record: Record<string, unknown> }[] = []
  for (const raw of data) {
    if (!raw || typeof raw !== 'object') continue
    const record = raw as Record<string, unknown>
    const id = typeof record.id === 'string' ? record.id : (typeof record.id === 'number' ? String(record.id) : '')
    if (!id || seen.has(id)) continue
    seen.add(id)

    candidates.push({ id, record })
  }
  // RingCentral returns newest-first; reverse to oldest-first.
  candidates.reverse()
  const batch = selectEventsAfterCursor(candidates, cursor.lastId, limit)
  const events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] = []
  for (const candidate of batch) {
    const record = candidate.record
    const from = record.from && typeof record.from === 'object' ? (record.from as Record<string, unknown>) : {}
    const to = record.to && typeof record.to === 'object' ? (record.to as Record<string, unknown>) : {}
    events.push({
      id: candidate.id,
      payload: {
        id: candidate.id,
        direction: typeof record.direction === 'string' ? record.direction : '',
        type: typeof record.type === 'string' ? record.type : '',
        result: typeof record.result === 'string' ? record.result : '',
        startTime: typeof record.startTime === 'string' ? record.startTime : '',
        duration: typeof record.duration === 'number' ? record.duration : null,
        fromPhoneNumber: typeof from.phoneNumber === 'string' ? from.phoneNumber : '',
        fromName: typeof from.name === 'string' ? from.name : '',
        toPhoneNumber: typeof to.phoneNumber === 'string' ? to.phoneNumber : '',
        toName: typeof to.name === 'string' ? to.name : '',
      },
      cursor: { lastId: candidate.id },
    })
  }
  return { events }
}

export const ringcentralEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, _config, cursor): Promise<EventTriggerPollResult> {
    const token = String(ctx.auth.accessToken || ctx.auth.apiKey || '')
    if (!token) throw new EventTriggerPollError('auth', 'RingCentral credential has no access token', 401)

    const baseline = cursor === null || cursor === undefined

    const parsed = typeof cursor === 'object' && cursor !== null ? (cursor as { lastId?: unknown }) : {}
    const lastId = typeof parsed.lastId === 'string' ? parsed.lastId : ''

    const response = await fetchWithoutRedirects(`${RINGCENTRAL_BASE}/restapi/v1.0/account/~/extension/~/call-log?perPage=${EVENT_TRIGGER_MAX_EVENTS_PER_POLL * 2}&view=Detailed`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      signal: ctx.signal ?? AbortSignal.timeout(20_000),
    })
    const body = await readBoundedJson<unknown>(response)
    throwForProviderStatus('RingCentral', response, body, { notFoundIsPermanent: true })
    const { events } = parseRingCentralCallLogResponse(body, { lastId }, baseline ? Number.POSITIVE_INFINITY : undefined)
    if (baseline) {
      return { events: [], nextCursor: events.length > 0 ? events[events.length - 1].cursor : { lastId } }
    }
    const nextCursor = events.length > 0 ? events[events.length - 1].cursor : { lastId }
    return { events, nextCursor }
  },
}
