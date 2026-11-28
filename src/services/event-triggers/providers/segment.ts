// Segment "new connected destination" event trigger provider.
//
// Segment's Public API lists a source's connected destinations as a snapshot,
// not a chronological event feed. Use a seenIds snapshot rather than assuming
// provider response order or sortable destination ids.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { EVENT_TRIGGER_MAX_EVENTS_PER_POLL } from '../helpers'
import { throwForProviderStatus } from './shared'

const SEGMENT_BASE = 'https://api.segmentapis.com'
const MAX_NAME_CHARS = 200

export interface SegmentCursor {
  seenIds: string[]
}

type SegmentEvent = { id: string; payload: Record<string, unknown>; cursor: unknown }

/** Parse Segment Public API's data.destinations snapshot. */
export function parseSegmentDestinationsResponse(
  body: unknown,
  cursor: SegmentCursor = { seenIds: [] },
  limit = EVENT_TRIGGER_MAX_EVENTS_PER_POLL,
): { events: SegmentEvent[]; seenIds: string[] } {
  const root = body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : {}
  const envelope = root.data && typeof root.data === 'object' && !Array.isArray(root.data) ? root.data as Record<string, unknown> : root
  const destinations = Array.isArray(envelope.destinations) ? envelope.destinations as Record<string, unknown>[] : []
  const seenIds = new Set(Array.isArray(cursor.seenIds) ? cursor.seenIds.filter((id): id is string => typeof id === 'string') : [])
  const events: SegmentEvent[] = []
  for (const destination of destinations) {
    if (!destination || typeof destination !== 'object') continue
    const id = typeof destination.id === 'string' ? destination.id : ''
    if (!id || seenIds.has(id)) continue
    const name = typeof destination.name === 'string' ? destination.name : ''
    events.push({
      id,
      payload: {
        id,
        name: name.length > MAX_NAME_CHARS ? name.slice(0, MAX_NAME_CHARS - 1) + '…' : name,
        enabled: typeof destination.enabled === 'boolean' ? destination.enabled : null,
        type: typeof destination.type === 'string' ? destination.type : '',
      },
      cursor: { seenIds: [...seenIds, id] },
    })
    seenIds.add(id)
    if (events.length >= limit) break
  }
  return { events, seenIds: [...seenIds] }
}

export const segmentEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, config, cursor): Promise<EventTriggerPollResult> {
    const token = String(ctx.auth.apiKey || ctx.auth.accessToken || '')
    if (!token) throw new EventTriggerPollError('auth', 'Segment credential has no access token', 401)

    const sourceId = typeof config.sourceId === 'string' ? config.sourceId.trim() : ''
    if (!sourceId) throw new EventTriggerPollError('permanent', 'Segment trigger needs a sourceId')

    const baseline = cursor === null || cursor === undefined
    const parsed = cursor && typeof cursor === 'object' && Array.isArray((cursor as SegmentCursor).seenIds)
      ? cursor as SegmentCursor
      : { seenIds: [] }

    const allDestinations: Record<string, unknown>[] = []
    let pageCursor = ''
    for (let page = 0; page < 20; page++) {
      const query = new URLSearchParams({ 'pagination.count': '100' })
      if (pageCursor) query.set('pagination.cursor', pageCursor)
      const response = await fetchWithoutRedirects(
        `${SEGMENT_BASE}/sources/${encodeURIComponent(sourceId)}/connected-destinations?${query.toString()}`,
        {
          method: 'GET',
          headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.segment.v1+json' },
          signal: ctx.signal ?? AbortSignal.timeout(20_000),
        },
      )
      const body = await readBoundedJson<unknown>(response)
      throwForProviderStatus('Segment', response, body, { notFoundIsPermanent: true })
      const root = body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : {}
      const envelope = root.data && typeof root.data === 'object' && !Array.isArray(root.data) ? root.data as Record<string, unknown> : root
      const destinations = Array.isArray(envelope.destinations) ? envelope.destinations as Record<string, unknown>[] : []
      allDestinations.push(...destinations)
      const pagination = envelope.pagination && typeof envelope.pagination === 'object' ? envelope.pagination as Record<string, unknown> : {}
      pageCursor = typeof pagination.next === 'string' ? pagination.next : ''
      if (!pageCursor) break
      if (page === 19) throw new EventTriggerPollError('server', 'Segment destination snapshot exceeds the bounded pagination window; retrying without advancing the cursor')
    }

    const snapshot = { data: { destinations: allDestinations } }
    if (baseline) {
      const { seenIds } = parseSegmentDestinationsResponse(snapshot, { seenIds: [] }, Number.POSITIVE_INFINITY)
      return { events: [], nextCursor: { seenIds } }
    }

    const { events, seenIds } = parseSegmentDestinationsResponse(snapshot, parsed)
    const nextCursor = events.length > 0 ? events[events.length - 1].cursor : { seenIds }
    return { events, nextCursor }
  },
}
