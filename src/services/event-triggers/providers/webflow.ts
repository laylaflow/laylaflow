// Webflow "new collection item" event trigger provider.
//
// GET /v2/collections/{collection_id}/items supports explicit createdOn
// descending order and offset pagination. We use the v2 `id` as the cursor
// and normalize the newest-first response into oldest-first delivery order.
//
// The first poll fetches a snapshot and stores its newest item id without
// emitting historical items.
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
    const id = typeof item.id === 'string' ? item.id : (typeof item._id === 'string' ? item._id : '')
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
    const fieldData = item.fieldData && typeof item.fieldData === 'object' && !Array.isArray(item.fieldData) ? item.fieldData as Record<string, unknown> : {}
    const rawName = typeof fieldData.name === 'string' ? fieldData.name : item.name
    const name = typeof rawName === 'string' ? rawName : ''
    const rawSlug = typeof fieldData.slug === 'string' ? fieldData.slug : item.slug
    const createdOn = typeof item.createdOn === 'string' ? item.createdOn : typeof item['created-on'] === 'string' ? item['created-on'] : ''
    const updatedOn = typeof item.lastUpdated === 'string' ? item.lastUpdated : typeof item.updatedOn === 'string' ? item.updatedOn : typeof item['updated-on'] === 'string' ? item['updated-on'] : ''
    const redactFieldData = (value: unknown, depth = 0): unknown => {
      if (depth > 8) return '[truncated]'
      if (Array.isArray(value)) return value.slice(0, 100).map(item => redactFieldData(item, depth + 1))
      if (!value || typeof value !== 'object') return value
      const safe: Record<string, unknown> = {}
      for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
        if (/(api.?key|token|secret|password|authorization|credential|private.?key)/i.test(key)) continue
        safe[key] = redactFieldData(nested, depth + 1)
      }
      return safe
    }
    const safeFieldData = redactFieldData(fieldData) as Record<string, unknown>
    if (Buffer.byteLength(JSON.stringify(safeFieldData) ?? '', 'utf8') > 8 * 1024) {
      events.push({ id: candidate.id, payload: { id: candidate.id, name: name.slice(0, MAX_NAME_CHARS), slug: typeof rawSlug === 'string' ? rawSlug : '', createdOn, updatedOn, truncated: true }, cursor: { lastId: candidate.id } })
      continue
    }
    events.push({
      id: candidate.id,
      payload: {
        id: candidate.id,
        name: name.length > MAX_NAME_CHARS ? name.slice(0, MAX_NAME_CHARS - 1) + '…' : name,
        slug: typeof rawSlug === 'string' ? rawSlug : '',
        archived: Boolean(item.isArchived ?? item._archived),
        draft: Boolean(item.isDraft ?? item._draft),
        createdOn,
        updatedOn,
        fieldData: safeFieldData,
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

    const allItems: Record<string, unknown>[] = []
    let total = 0
    let offset = 0
    let foundCursor = !lastId
    for (let page = 0; page < (baseline ? 1 : 20); page++) {
      const response = await fetchWithoutRedirects(
        `${WEBFLOW_BASE}/v2/collections/${encodeURIComponent(collectionId)}/items?offset=${offset}&limit=100&sortBy=createdOn&sortOrder=desc`,
        {
          method: 'GET',
          headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
          signal: ctx.signal ?? AbortSignal.timeout(20_000),
        },
      )
      const body = await readBoundedJson<unknown>(response)
      throwForProviderStatus('Webflow', response, body, { notFoundIsPermanent: true })
      const root = body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : {}
      const items = Array.isArray(root.items) ? root.items as Record<string, unknown>[] : []
      const pagination = root.pagination && typeof root.pagination === 'object' ? root.pagination as Record<string, unknown> : {}
      total = typeof pagination.total === 'number' ? pagination.total : total || items.length
      allItems.push(...items)
      if (lastId && items.some(item => item && (item.id === lastId || item._id === lastId))) {
        foundCursor = true
        break
      }
      offset += 100
      if (baseline || items.length < 100 || offset >= total) break
    }

    if (!baseline && lastId && !foundCursor && offset < total) {
      throw new EventTriggerPollError('server', 'Webflow collection backlog exceeds the bounded pagination window; retrying without advancing the cursor')
    }
    const { events } = parseWebflowItemsResponse({ items: allItems }, { lastId }, baseline ? Number.POSITIVE_INFINITY : undefined)
    if (baseline) {
      return { events: [], nextCursor: events.length > 0 ? events[events.length - 1].cursor : { lastId } }
    }
    const nextCursor = events.length > 0 ? events[events.length - 1].cursor : { lastId }
    return { events, nextCursor }
  },
}
