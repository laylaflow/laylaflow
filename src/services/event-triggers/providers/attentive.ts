// Attentive "new subscriber" event trigger provider.
//
// GET /v1/subscribers returns subscribers newest-first. We use the
// subscriber id (string) as the cursor.
//
// Baseline (cursor null): read one bounded page, save its newest record ID,
// and emit nothing. The next poll therefore sees only records after creation.
//
// Payload: subscriber id, email, phone, createdAt. Never carries the
// Attentive API token.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { EVENT_TRIGGER_MAX_EVENTS_PER_POLL } from '../helpers'
import { selectEventsAfterCursor, throwForProviderStatus, getBaselineCursorId } from './shared'

const ATTENTIVE_BASE = 'https://api.attentivemobile.com'
const MAX_STRING_CHARS = 200

export interface AttentiveCursor {
  lastId: string
}

/** Parse an Attentive subscribers-list response against the cursor. Exported for tests. */
export function parseAttentiveSubscribersResponse(
  body: unknown,
  cursor: AttentiveCursor,
  limit = EVENT_TRIGGER_MAX_EVENTS_PER_POLL,
): { events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] } {
  const root = body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : {}
  const subscribers = Array.isArray(root.subscribers)
    ? root.subscribers as Record<string, unknown>[]
    : (Array.isArray(body) ? body as Record<string, unknown>[] : [])
  const seen = new Set<string>()
  const candidates: { id: string; subscriber: Record<string, unknown> }[] = []
  for (const raw of subscribers) {
    if (!raw || typeof raw !== 'object') continue
    const subscriber = raw as Record<string, unknown>
    const id = typeof subscriber.id === 'string'
      ? subscriber.id
      : (typeof subscriber.id === 'number' ? String(subscriber.id) : '')
    if (!id || seen.has(id)) continue
    seen.add(id)
    candidates.push({ id, subscriber })
  }
  // Attentive returns newest-first; reverse to oldest-first.
  candidates.reverse()
  const batch = selectEventsAfterCursor(candidates, cursor.lastId, limit)
  const events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] = []
  for (const candidate of batch) {
    const subscriber = candidate.subscriber
    const truncate = (value: unknown): string => {
      if (typeof value !== 'string') return ''
      return value.length > MAX_STRING_CHARS ? value.slice(0, MAX_STRING_CHARS - 1) + '…' : value
    }
    events.push({
      id: candidate.id,
      payload: {
        id: candidate.id,
        email: truncate(subscriber.email),
        phone: truncate(subscriber.phone),
        createdAt: typeof subscriber.createdAt === 'string'
          ? subscriber.createdAt
          : (typeof subscriber.created_at === 'string' ? subscriber.created_at : ''),
      },
      cursor: { lastId: candidate.id },
    })
  }
  return { events }
}

export const attentiveEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, _config, cursor): Promise<EventTriggerPollResult> {
    const token = String(ctx.auth.apiKey || ctx.auth.accessToken || '')
    if (!token) throw new EventTriggerPollError('auth', 'Attentive credential has no API token', 401)

    const baseline = cursor === null || cursor === undefined
    const parsed = typeof cursor === 'object' && cursor !== null ? (cursor as { lastId?: unknown }) : {}
    const lastId = typeof parsed.lastId === 'string' ? parsed.lastId : ''

    const response = await fetchWithoutRedirects(`${ATTENTIVE_BASE}/v1/subscribers?limit=${EVENT_TRIGGER_MAX_EVENTS_PER_POLL * 2}`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      signal: ctx.signal ?? AbortSignal.timeout(20_000),
    })
    const body = await readBoundedJson<unknown>(response)
    throwForProviderStatus('Attentive', response, body, { notFoundIsPermanent: true })
    if (baseline) {
      return { events: [], nextCursor: { lastId: getBaselineCursorId(body, ['subscribers']) || getBaselineCursorId(body, []) } }
    }
    const { events } = parseAttentiveSubscribersResponse(body, { lastId })
    const nextCursor = events.length > 0 ? events[events.length - 1].cursor : { lastId }
    return { events, nextCursor }
  },
}
