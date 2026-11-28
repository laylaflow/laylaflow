// Split "new split" event trigger provider.
//
// GET /v2/splits returns splits newest-first. Split's stable identifier is
// its name (string), so the cursor is the split name.
//
// Baseline (cursor null): read one bounded page, save its newest record ID,
// and emit nothing. The next poll therefore sees only records after creation.
//
// Payload: split name (id), description, status, trafficType. Never
// carries the Split admin API token.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { EVENT_TRIGGER_MAX_EVENTS_PER_POLL } from '../helpers'
import { selectEventsAfterCursor, throwForProviderStatus, getBaselineCursorId } from './shared'

const SPLIT_BASE = 'https://api.split.io'
const MAX_STRING_CHARS = 4_000

export interface SplitCursor {
  /** The split name (Split's stable identifier) of the most recent processed split. */
  lastId: string
}

/** Parse a Split splits-list response against the cursor. Exported for tests. */
export function parseSplitSplitsResponse(
  body: unknown,
  cursor: SplitCursor,
  limit = EVENT_TRIGGER_MAX_EVENTS_PER_POLL,
): { events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] } {
  const root = body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : {}
  const splits = Array.isArray(root.objects)
    ? root.objects as Record<string, unknown>[]
    : (Array.isArray(root.data) ? root.data as Record<string, unknown>[] : (Array.isArray(body) ? body as Record<string, unknown>[] : []))
  const seen = new Set<string>()
  const candidates: { id: string; split: Record<string, unknown> }[] = []
  for (const raw of splits) {
    if (!raw || typeof raw !== 'object') continue
    const split = raw as Record<string, unknown>
    const name = typeof split.name === 'string' ? split.name : ''
    if (!name || seen.has(name)) continue
    seen.add(name)
    candidates.push({ id: name, split })
  }
  // Split returns newest-first; reverse to oldest-first.
  candidates.reverse()
  const batch = selectEventsAfterCursor(candidates, cursor.lastId, limit)
  const events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] = []
  for (const candidate of batch) {
    const split = candidate.split
    const truncate = (value: unknown): string => {
      if (typeof value !== 'string') return ''
      return value.length > MAX_STRING_CHARS ? value.slice(0, MAX_STRING_CHARS - 1) + '…' : value
    }
    events.push({
      id: candidate.id,
      payload: {
        id: candidate.id,
        name: candidate.id,
        description: truncate(split.description),
        status: typeof split.status === 'string' ? split.status : '',
        trafficType: typeof split.trafficType === 'string'
          ? split.trafficType
          : (typeof split.trafficType === 'object' && split.trafficType !== null && typeof (split.trafficType as Record<string, unknown>).id === 'string'
            ? (split.trafficType as Record<string, unknown>).id as string
            : ''),
      },
      cursor: { lastId: candidate.id },
    })
  }
  return { events }
}

export const splitEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, _config, cursor): Promise<EventTriggerPollResult> {
    const token = String(ctx.auth.apiKey || ctx.auth.accessToken || '')
    if (!token) throw new EventTriggerPollError('auth', 'Split credential has no admin API token', 401)

    const baseline = cursor === null || cursor === undefined
    const parsed = typeof cursor === 'object' && cursor !== null ? (cursor as { lastId?: unknown }) : {}
    const lastId = typeof parsed.lastId === 'string' ? parsed.lastId : ''

    const params = new URLSearchParams({
      offset: '0',
      limit: String(EVENT_TRIGGER_MAX_EVENTS_PER_POLL * 2),
    })
    const response = await fetchWithoutRedirects(`${SPLIT_BASE}/v2/splits?${params.toString()}`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      signal: ctx.signal ?? AbortSignal.timeout(20_000),
    })
    const body = await readBoundedJson<unknown>(response)
    throwForProviderStatus('Split', response, body, { notFoundIsPermanent: true })
    if (baseline) {
      return { events: [], nextCursor: { lastId: getBaselineCursorId(body, ['objects'], 'name') || getBaselineCursorId(body, ['data'], 'name') || getBaselineCursorId(body, [], 'name') } }
    }
    const { events } = parseSplitSplitsResponse(body, { lastId })
    const nextCursor = events.length > 0 ? events[events.length - 1].cursor : { lastId }
    return { events, nextCursor }
  },
}
