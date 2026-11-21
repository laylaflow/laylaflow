// Monday.com "new update" event trigger provider.
//
// Monday.com's API is GraphQL. We query the most recent updates on the
// account and use the update id (numeric, sortable) as the cursor.
//
// Baseline (cursor null): read one bounded page, save its newest record ID,
// and emit nothing. The next poll therefore sees only records after creation.
//
// Payload: update id, body, created_at, creator id, creator name. Never
// carries the Monday.com API token.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { EVENT_TRIGGER_MAX_EVENTS_PER_POLL } from '../helpers'
import { throwForProviderStatus, getBaselineCursorId } from './shared'

const MONDAY_BASE = 'https://api.monday.com/v2'
const MAX_STRING_CHARS = 4_000

export interface MondayUpdatesCursor {
  lastId: string
}

/** Parse a Monday.com updates GraphQL response against the cursor. Exported for tests. */
export function parseMondayUpdatesResponse(
  body: unknown,
  cursor: MondayUpdatesCursor,
): { events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] } {
  const data = (body && typeof body === 'object' ? (body as Record<string, unknown>).data : null) as Record<string, unknown> | null
  const updates = data && Array.isArray(data.updates) ? (data.updates as Record<string, unknown>[]) : []
  const seen = new Set<string>([cursor.lastId])
  const candidates: { id: string; numericId: number; update: Record<string, unknown> }[] = []
  for (const raw of updates) {
    if (!raw || typeof raw !== 'object') continue
    const update = raw as Record<string, unknown>
    const id = typeof update.id === 'string'
      ? update.id
      : (typeof update.id === 'number' ? String(update.id) : '')
    if (!id || seen.has(id)) continue
    const numericId = Number(id)
    if (!Number.isFinite(numericId)) continue
    if (cursor.lastId && numericId <= Number(cursor.lastId)) continue
    candidates.push({ id, numericId, update })
  }
  // Oldest first — Monday update ids are monotonic numerics.
  candidates.sort((a, b) => a.numericId - b.numericId)
  const batch = candidates.slice(0, EVENT_TRIGGER_MAX_EVENTS_PER_POLL)
  const events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] = []
  for (const candidate of batch) {
    const update = candidate.update
    const creator = update.creator && typeof update.creator === 'object' ? (update.creator as Record<string, unknown>) : {}
    const truncate = (value: unknown): string => {
      if (typeof value !== 'string') return ''
      return value.length > MAX_STRING_CHARS ? value.slice(0, MAX_STRING_CHARS - 1) + '…' : value
    }
    events.push({
      id: candidate.id,
      payload: {
        id: candidate.id,
        body: truncate(update.body),
        createdAt: typeof update.created_at === 'string' ? update.created_at : '',
        creatorId: typeof creator.id === 'string'
          ? creator.id
          : (typeof creator.id === 'number' ? String(creator.id) : ''),
        creatorName: typeof creator.name === 'string' ? creator.name : '',
      },
      cursor: { lastId: candidate.id },
    })
  }
  return { events }
}

export const mondayUpdatesEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, _config, cursor): Promise<EventTriggerPollResult> {
    const token = String(ctx.auth.accessToken || ctx.auth.apiKey || '')
    if (!token) throw new EventTriggerPollError('auth', 'Monday.com credential has no API token', 401)

    const baseline = cursor === null || cursor === undefined
    const parsed = typeof cursor === 'object' && cursor !== null ? (cursor as { lastId?: unknown }) : {}
    const lastId = typeof parsed.lastId === 'string' ? parsed.lastId : ''

    const query = `query { updates(limit: ${EVENT_TRIGGER_MAX_EVENTS_PER_POLL * 2}) { id body created_at creator { id name } } }`
    const response = await fetchWithoutRedirects(MONDAY_BASE, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ query }),
      signal: ctx.signal ?? AbortSignal.timeout(20_000),
    })
    const body = await readBoundedJson<unknown>(response)
    throwForProviderStatus('Monday.com', response, body, { notFoundIsPermanent: true })
    if (baseline) {
      return { events: [], nextCursor: { lastId: getBaselineCursorId(body, ['data', 'updates'], 'id', true) } }
    }
    const { events } = parseMondayUpdatesResponse(body, { lastId })
    const nextCursor = events.length > 0 ? events[events.length - 1].cursor : { lastId }
    return { events, nextCursor }
  },
}
