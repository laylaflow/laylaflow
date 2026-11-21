// Segment "new event" event trigger provider.
//
// Segment doesn't expose a polling events API — events stream through the
// Tracking API. Instead, the Config API exposes
// GET /v1/sources/{source_id}/connected_destinations which lists the
// destinations wired to a source. We use the destination id as the cursor so
// a new destination connected to the source fires a trigger event. The
// source_id comes from the trigger config.
//
// Baseline (cursor null): cursor at "now", nothing fires, no API call — a
// new trigger never replays the source's existing destinations.
//
// Payload: destination id, name, destination name, source id, enabled,
// created_at. Never carries the Segment access token.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { EVENT_TRIGGER_MAX_EVENTS_PER_POLL } from '../helpers'
import { selectEventsAfterCursor, throwForProviderStatus } from './shared'

const SEGMENT_BASE = 'https://api.segmentapis.com'
const MAX_NAME_CHARS = 200

export interface SegmentTriggerConfig {
  sourceId: string
}

export interface SegmentCursor {
  lastId: string
}

/** Parse a Segment connected-destinations response against the cursor. Exported for tests. */
export function parseSegmentDestinationsResponse(
  body: unknown,
  cursor: SegmentCursor,
  limit = EVENT_TRIGGER_MAX_EVENTS_PER_POLL,
): { events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] } {
  const root = body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : {}
  const envelope = root.data && typeof root.data === 'object' && !Array.isArray(root.data) ? root.data as Record<string, unknown> : root
  const data = envelope.destinations as Record<string, unknown>[] | null
  if (!Array.isArray(data)) return { events: [] }
  const seen = new Set<string>()
  const candidates: { id: string; destination: Record<string, unknown> }[] = []
  for (const raw of data) {
    if (!raw || typeof raw !== 'object') continue
    const destination = raw as Record<string, unknown>
    const id = typeof destination.id === 'string' ? destination.id : ''
    if (!id || seen.has(id)) continue
    seen.add(id)

    candidates.push({ id, destination })
  }
  // Segment's API returns destinations newest-first; reverse to oldest-first.
  candidates.reverse()
  const batch = selectEventsAfterCursor(candidates, cursor.lastId, limit)
  const events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] = []
  for (const candidate of batch) {
    const destination = candidate.destination
    const truncate = (value: unknown): string => {
      if (typeof value !== 'string') return ''
      return value.length > MAX_NAME_CHARS ? value.slice(0, MAX_NAME_CHARS - 1) + '…' : value
    }
    events.push({
      id: candidate.id,
      payload: {
        id: candidate.id,
        name: truncate(destination.name),
        destinationName: truncate(destination.destinationName ?? destination.destination_name),
        sourceId: typeof destination.sourceId === 'string' ? destination.sourceId : (typeof destination.source_id === 'string' ? destination.source_id : ''),
        enabled: Boolean(destination.enabled),
        createdAt: typeof destination.createdAt === 'string' ? destination.createdAt : (typeof destination.created_at === 'string' ? destination.created_at : ''),
      },
      cursor: { lastId: candidate.id },
    })
  }
  return { events }
}

export const segmentEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, config, cursor): Promise<EventTriggerPollResult> {
    const token = String(ctx.auth.apiKey || ctx.auth.accessToken || '')
    if (!token) throw new EventTriggerPollError('auth', 'Segment credential has no access token', 401)

    const sourceId = typeof config.sourceId === 'string' ? config.sourceId.trim() : ''
    if (!sourceId) throw new EventTriggerPollError('permanent', 'Segment trigger needs a sourceId')

    const baseline = cursor === null || cursor === undefined

    const parsed = typeof cursor === 'object' && cursor !== null ? (cursor as { lastId?: unknown }) : {}
    const lastId = typeof parsed.lastId === 'string' ? parsed.lastId : ''

    const response = await fetchWithoutRedirects(`${SEGMENT_BASE}/sources/${encodeURIComponent(sourceId)}/connected-destinations?pagination=pagination.count=100`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.segment.v1+json' },
      signal: ctx.signal ?? AbortSignal.timeout(20_000),
    })
    const body = await readBoundedJson<unknown>(response)
    throwForProviderStatus('Segment', response, body, { notFoundIsPermanent: true })
    const { events } = parseSegmentDestinationsResponse(body, { lastId }, baseline ? Number.POSITIVE_INFINITY : undefined)
    if (baseline) {
      return { events: [], nextCursor: events.length > 0 ? events[events.length - 1].cursor : { lastId } }
    }
    const nextCursor = events.length > 0 ? events[events.length - 1].cursor : { lastId }
    return { events, nextCursor }
  },
}
