// Webflow "new collection item" event trigger provider.
//
// GET /collections/{collection_id}/items?limit=N returns collection items
// newest-first (Webflow's default sort is by createdOn desc). We use the
// item id (string `_id`) as the cursor — Webflow item ids are unique; the
// API returns newest-first so we reverse the page to deliver oldest-first
// and skip the id we have already seen. The collection_id comes from the
// trigger config.
//
// Baseline (cursor null): cursor at "now", nothing fires, no API call — a
// new trigger never replays the collection's existing items.
//
// Payload: item id, name, slug, archived, draft, created on, updated on.
// Never carries the Webflow access token.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { EVENT_TRIGGER_MAX_EVENTS_PER_POLL } from '../helpers'
import { selectEventsAfterCursor, throwForProviderStatus } from './shared'

const WEBFLOW_BASE = 'https://api.webflow.com'
const MAX_NAME_CHARS = 4_000

export interface WebflowTriggerConfig {
  collectionId: string
}

export interface WebflowCursor {
  lastId: string
}

/** Parse a Webflow collection items-list response against the cursor. Exported for tests. */
export function parseWebflowItemsResponse(
  body: unknown,
  cursor: WebflowCursor,
  limit = EVENT_TRIGGER_MAX_EVENTS_PER_POLL,
): { events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] } {
  const data = (body && typeof body === 'object' ? (body as Record<string, unknown>).items : null) as Record<string, unknown>[] | null
  if (!Array.isArray(data)) return { events: [] }
  const seen = new Set<string>()
  const candidates: { id: string; item: Record<string, unknown> }[] = []
  for (const raw of data) {
    if (!raw || typeof raw !== 'object') continue
    const item = raw as Record<string, unknown>
    const id = typeof item._id === 'string' ? item._id : ''
    if (!id || seen.has(id)) continue
    seen.add(id)

    candidates.push({ id, item })
  }
  // Webflow returns newest-first; reverse to oldest-first.
  candidates.reverse()
  const batch = selectEventsAfterCursor(candidates, cursor.lastId, limit)
  const events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] = []
  for (const candidate of batch) {
    const item = candidate.item
    const name = typeof item.name === 'string' ? item.name : ''
    events.push({
      id: candidate.id,
      payload: {
        id: candidate.id,
        name: name.length > MAX_NAME_CHARS ? name.slice(0, MAX_NAME_CHARS - 1) + '…' : name,
        slug: typeof item.slug === 'string' ? item.slug : '',
        archived: Boolean(item._archived),
        draft: Boolean(item._draft),
        createdOn: typeof item['created-on'] === 'string' ? item['created-on'] : (typeof item.createdOn === 'string' ? item.createdOn : ''),
        updatedOn: typeof item['updated-on'] === 'string' ? item['updated-on'] : (typeof item.updatedOn === 'string' ? item.updatedOn : ''),
      },
      cursor: { lastId: candidate.id },
    })
  }
  return { events }
}

export const webflowEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, config, cursor): Promise<EventTriggerPollResult> {
    const token = String(ctx.auth.accessToken || ctx.auth.apiKey || '')
    if (!token) throw new EventTriggerPollError('auth', 'Webflow credential has no access token', 401)

    const collectionId = typeof config.collectionId === 'string' ? config.collectionId.trim() : ''
    if (!collectionId) throw new EventTriggerPollError('permanent', 'Webflow trigger needs a collectionId')

    const baseline = cursor === null || cursor === undefined

    const parsed = typeof cursor === 'object' && cursor !== null ? (cursor as { lastId?: unknown }) : {}
    const lastId = typeof parsed.lastId === 'string' ? parsed.lastId : ''

    const response = await fetchWithoutRedirects(`${WEBFLOW_BASE}/collections/${encodeURIComponent(collectionId)}/items?limit=${EVENT_TRIGGER_MAX_EVENTS_PER_POLL * 2}`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      signal: ctx.signal ?? AbortSignal.timeout(20_000),
    })
    const body = await readBoundedJson<unknown>(response)
    throwForProviderStatus('Webflow', response, body, { notFoundIsPermanent: true })
    const { events } = parseWebflowItemsResponse(body, { lastId }, baseline ? Number.POSITIVE_INFINITY : undefined)
    if (baseline) {
      return { events: [], nextCursor: events.length > 0 ? events[events.length - 1].cursor : { lastId } }
    }
    const nextCursor = events.length > 0 ? events[events.length - 1].cursor : { lastId }
    return { events, nextCursor }
  },
}
