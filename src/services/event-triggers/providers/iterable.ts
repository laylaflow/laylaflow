// Iterable "new static list" event trigger provider.
//
// Iterable exposes GET /api/lists for a project's static lists; it does not
// expose a global list-events endpoint. The endpoint returns a full snapshot
// without documented ordering or pagination, so use a seenIds snapshot rather
// than assuming that list ids are chronological.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { EVENT_TRIGGER_MAX_EVENTS_PER_POLL } from '../helpers'
import { throwForProviderStatus } from './shared'

const ITERABLE_BASE = 'https://api.iterable.com'
const MAX_NAME_CHARS = 200

export interface IterableCursor {
  seenIds: string[]
}

type IterableEvent = { id: string; payload: Record<string, unknown>; cursor: unknown }

/** Parse a full Iterable lists snapshot against the stored set of ids. */
export function parseIterableListsResponse(
  body: unknown,
  cursor: IterableCursor = { seenIds: [] },
  limit = EVENT_TRIGGER_MAX_EVENTS_PER_POLL,
): { events: IterableEvent[]; seenIds: string[] } {
  const root = body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : {}
  const lists = Array.isArray(root.lists) ? root.lists as Record<string, unknown>[] : []
  const seenIds = new Set(Array.isArray(cursor.seenIds) ? cursor.seenIds.filter((id): id is string => typeof id === 'string') : [])
  const events: IterableEvent[] = []
  for (const list of lists) {
    if (!list || typeof list !== 'object') continue
    const id = typeof list.id === 'string' ? list.id : typeof list.id === 'number' ? String(list.id) : ''
    if (!id || seenIds.has(id)) continue
    const name = typeof list.name === 'string' ? list.name : ''
    events.push({
      id,
      payload: {
        id,
        name: name.length > MAX_NAME_CHARS ? name.slice(0, MAX_NAME_CHARS - 1) + '…' : name,
        description: typeof list.description === 'string' ? list.description.slice(0, 500) : '',
        listType: typeof list.listType === 'string' ? list.listType : '',
        createdAt: typeof list.createdAt === 'number' ? list.createdAt : null,
        updatedAt: typeof list.updatedAt === 'number' ? list.updatedAt : null,
      },
      cursor: { seenIds: [...seenIds, id] },
    })
    seenIds.add(id)
    if (events.length >= limit) break
  }
  return { events, seenIds: [...seenIds] }
}

export const iterableEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, _config, cursor): Promise<EventTriggerPollResult> {
    const apiKey = String(ctx.auth.apiKey || ctx.auth.accessToken || '')
    if (!apiKey) throw new EventTriggerPollError('auth', 'Iterable credential has no API key', 401)

    const baseline = cursor === null || cursor === undefined
    const parsed = cursor && typeof cursor === 'object' && Array.isArray((cursor as IterableCursor).seenIds)
      ? cursor as IterableCursor
      : { seenIds: [] }

    const response = await fetchWithoutRedirects(`${ITERABLE_BASE}/api/lists`, {
      method: 'GET',
      headers: { 'Api-Key': apiKey, Accept: 'application/json' },
      signal: ctx.signal ?? AbortSignal.timeout(20_000),
    })
    const body = await readBoundedJson<unknown>(response)
    throwForProviderStatus('Iterable', response, body, { notFoundIsPermanent: true })

    if (baseline) {
      const { seenIds } = parseIterableListsResponse(body, { seenIds: [] }, Number.POSITIVE_INFINITY)
      return { events: [], nextCursor: { seenIds } }
    }

    const { events, seenIds } = parseIterableListsResponse(body, parsed)
    const nextCursor = events.length > 0 ? events[events.length - 1].cursor : { seenIds }
    return { events, nextCursor }
  },
}
