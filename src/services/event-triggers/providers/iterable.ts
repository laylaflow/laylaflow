// Iterable "new event" event trigger provider.
//
// Iterable doesn't expose a list-events endpoint — events stream through
// the Track API. Instead, the Lists API exposes
// GET /api/v1/lists which lists subscriber lists. We use the list id as the
// cursor so a new list (or the subscribers added to a new list) fires a
// trigger event. Auth uses the `Api-Key` header.
//
// Baseline (cursor null): cursor at "now", nothing fires, no API call — a
// new trigger never replays the project's existing lists.
//
// Payload: list id, name, created at, updated at. Never carries the Iterable
// API key.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { EVENT_TRIGGER_MAX_EVENTS_PER_POLL } from '../helpers'
import { selectEventsAfterCursor, throwForProviderStatus } from './shared'

const ITERABLE_BASE = 'https://api.iterable.com'
const MAX_NAME_CHARS = 200

export interface IterableCursor {
  lastId: string
}

/** Parse an Iterable lists-list response against the cursor. Exported for tests. */
export function parseIterableListsResponse(
  body: unknown,
  cursor: IterableCursor,
  limit = EVENT_TRIGGER_MAX_EVENTS_PER_POLL,
): { events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] } {
  const data = (body && typeof body === 'object' ? (body as Record<string, unknown>).lists : null) as Record<string, unknown>[] | null
  if (!Array.isArray(data)) return { events: [] }
  const seen = new Set<string>()
  const candidates: { id: string; list: Record<string, unknown> }[] = []
  for (const raw of data) {
    if (!raw || typeof raw !== 'object') continue
    const list = raw as Record<string, unknown>
    const id = typeof list.id === 'string' ? list.id : (typeof list.id === 'number' ? String(list.id) : '')
    if (!id || seen.has(id)) continue
    seen.add(id)

    candidates.push({ id, list })
  }
  // Iterable returns lists newest-first; reverse to oldest-first.
  candidates.reverse()
  const batch = selectEventsAfterCursor(candidates, cursor.lastId, limit)
  const events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] = []
  for (const candidate of batch) {
    const list = candidate.list
    const truncate = (value: unknown): string => {
      if (typeof value !== 'string') return ''
      return value.length > MAX_NAME_CHARS ? value.slice(0, MAX_NAME_CHARS - 1) + '…' : value
    }
    events.push({
      id: candidate.id,
      payload: {
        id: candidate.id,
        name: truncate(list.name),
        createdAt: typeof list.createdAt === 'number' ? list.createdAt : null,
        updatedAt: typeof list.updatedAt === 'number' ? list.updatedAt : null,
      },
      cursor: { lastId: candidate.id },
    })
  }
  return { events }
}

export const iterableEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, _config, cursor): Promise<EventTriggerPollResult> {
    const apiKey = String(ctx.auth.apiKey || ctx.auth.accessToken || '')
    if (!apiKey) throw new EventTriggerPollError('auth', 'Iterable credential has no API key', 401)

    const baseline = cursor === null || cursor === undefined

    const parsed = typeof cursor === 'object' && cursor !== null ? (cursor as { lastId?: unknown }) : {}
    const lastId = typeof parsed.lastId === 'string' ? parsed.lastId : ''

    const response = await fetchWithoutRedirects(`${ITERABLE_BASE}/api/v1/lists`, {
      method: 'GET',
      headers: { 'Api-Key': apiKey, Accept: 'application/json' },
      signal: ctx.signal ?? AbortSignal.timeout(20_000),
    })
    const body = await readBoundedJson<unknown>(response)
    throwForProviderStatus('Iterable', response, body, { notFoundIsPermanent: true })
    const { events } = parseIterableListsResponse(body, { lastId }, baseline ? Number.POSITIVE_INFINITY : undefined)
    if (baseline) {
      return { events: [], nextCursor: events.length > 0 ? events[events.length - 1].cursor : { lastId } }
    }
    const nextCursor = events.length > 0 ? events[events.length - 1].cursor : { lastId }
    return { events, nextCursor }
  },
}
