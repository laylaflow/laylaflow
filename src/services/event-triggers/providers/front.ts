// Front "new conversation" event trigger provider.
//
// GET /api/v1/conversations returns conversations newest-first. We use the
// conversation id (string) as the cursor.
//
// Baseline (cursor null): read one bounded page, save its newest record ID,
// and emit nothing. The next poll therefore sees only records after creation.
//
// Payload: conversation id, status, subject, createdAt, updatedAt. Never
// carries the Front API token.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { EVENT_TRIGGER_MAX_EVENTS_PER_POLL } from '../helpers'
import { selectEventsAfterCursor, throwForProviderStatus, getBaselineCursorId } from './shared'

const FRONT_BASE = 'https://api2.frontapp.com'
const MAX_STRING_CHARS = 200

export interface FrontCursor {
  lastId: string
}

/** Parse a Front conversations-list response against the cursor. Exported for tests. */
export function parseFrontConversationsResponse(
  body: unknown,
  cursor: FrontCursor,
  limit = EVENT_TRIGGER_MAX_EVENTS_PER_POLL,
): { events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] } {
  const root = body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : {}
  const conversations = Array.isArray(root._results)
    ? root._results as Record<string, unknown>[]
    : (Array.isArray(root.results) ? root.results as Record<string, unknown>[] : (Array.isArray(body) ? body as Record<string, unknown>[] : []))
  const seen = new Set<string>()
  const candidates: { id: string; conversation: Record<string, unknown> }[] = []
  for (const raw of conversations) {
    if (!raw || typeof raw !== 'object') continue
    const conversation = raw as Record<string, unknown>
    const id = typeof conversation.id === 'string'
      ? conversation.id
      : (typeof conversation.id === 'number' ? String(conversation.id) : '')
    if (!id || seen.has(id)) continue
    seen.add(id)
    candidates.push({ id, conversation })
  }
  // Front returns newest-first; reverse to oldest-first.
  candidates.reverse()
  const batch = selectEventsAfterCursor(candidates, cursor.lastId, limit)
  const events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] = []
  for (const candidate of batch) {
    const conversation = candidate.conversation
    const truncate = (value: unknown): string => {
      if (typeof value !== 'string') return ''
      return value.length > MAX_STRING_CHARS ? value.slice(0, MAX_STRING_CHARS - 1) + '…' : value
    }
    events.push({
      id: candidate.id,
      payload: {
        id: candidate.id,
        status: typeof conversation.status === 'string' ? conversation.status : '',
        subject: truncate(conversation.subject),
        createdAt: typeof conversation.created_at === 'string' ? conversation.created_at : (typeof conversation.created_at === 'number' ? String(conversation.created_at) : ''),
        updatedAt: typeof conversation.updated_at === 'string' ? conversation.updated_at : (typeof conversation.updated_at === 'number' ? String(conversation.updated_at) : ''),
      },
      cursor: { lastId: candidate.id },
    })
  }
  return { events }
}

export const frontEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, _config, cursor): Promise<EventTriggerPollResult> {
    const token = String(ctx.auth.apiKey || ctx.auth.accessToken || '')
    if (!token) throw new EventTriggerPollError('auth', 'Front credential has no API token', 401)

    const baseline = cursor === null || cursor === undefined
    const parsed = typeof cursor === 'object' && cursor !== null ? (cursor as { lastId?: unknown }) : {}
    const lastId = typeof parsed.lastId === 'string' ? parsed.lastId : ''

    const response = await fetchWithoutRedirects(`${FRONT_BASE}/api/v1/conversations?limit=${EVENT_TRIGGER_MAX_EVENTS_PER_POLL * 2}`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      signal: ctx.signal ?? AbortSignal.timeout(20_000),
    })
    const body = await readBoundedJson<unknown>(response)
    throwForProviderStatus('Front', response, body, { notFoundIsPermanent: true })
    if (baseline) {
      return { events: [], nextCursor: { lastId: getBaselineCursorId(body, ['_results']) || getBaselineCursorId(body, ['results']) } }
    }
    const { events } = parseFrontConversationsResponse(body, { lastId })
    const nextCursor = events.length > 0 ? events[events.length - 1].cursor : { lastId }
    return { events, nextCursor }
  },
}
