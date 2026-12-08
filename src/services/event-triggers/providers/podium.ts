// Podium "new message" event trigger provider.
//
// GET /v1/messages returns messages newest-first. We use the message id
// (string) as the cursor.
//
// Baseline (cursor null): read one bounded page, save its newest record ID,
// and emit nothing. The next poll therefore sees only records after creation.
//
// Payload: message id, body, createdAt, participantId. Never carries the
// Podium API token.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { EVENT_TRIGGER_MAX_EVENTS_PER_POLL } from '../helpers'
import { selectEventsAfterCursor, throwForProviderStatus, getBaselineCursorId } from './shared'

const PODIUM_BASE = 'https://api.podium.com'
const MAX_STRING_CHARS = 200

export interface PodiumCursor {
  lastId: string
}

/** Parse a Podium messages-list response against the cursor. Exported for tests. */
export function parsePodiumMessagesResponse(
  body: unknown,
  cursor: PodiumCursor,
  limit = EVENT_TRIGGER_MAX_EVENTS_PER_POLL,
): { events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] } {
  const root = body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : {}
  const messages = Array.isArray(root.data)
    ? root.data as Record<string, unknown>[]
    : (Array.isArray(root.messages) ? root.messages as Record<string, unknown>[] : (Array.isArray(body) ? body as Record<string, unknown>[] : []))
  const seen = new Set<string>()
  const candidates: { id: string; message: Record<string, unknown> }[] = []
  for (const raw of messages) {
    if (!raw || typeof raw !== 'object') continue
    const message = raw as Record<string, unknown>
    const id = typeof message.id === 'string'
      ? message.id
      : (typeof message.id === 'number' ? String(message.id) : '')
    if (!id || seen.has(id)) continue
    seen.add(id)
    candidates.push({ id, message })
  }
  // Podium returns newest-first; reverse to oldest-first.
  candidates.reverse()
  const batch = selectEventsAfterCursor(candidates, cursor.lastId, limit)
  const events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] = []
  for (const candidate of batch) {
    const message = candidate.message
    const truncate = (value: unknown): string => {
      if (typeof value !== 'string') return ''
      return value.length > MAX_STRING_CHARS ? value.slice(0, MAX_STRING_CHARS - 1) + '…' : value
    }
    events.push({
      id: candidate.id,
      payload: {
        id: candidate.id,
        body: truncate(message.body),
        createdAt: typeof message.createdAt === 'string'
          ? message.createdAt
          : (typeof message.created_at === 'string' ? message.created_at : ''),
        participantId: typeof message.participantId === 'string'
          ? message.participantId
          : (typeof message.participant_id === 'string' ? message.participant_id : ''),
      },
      cursor: { lastId: candidate.id },
    })
  }
  return { events }
}

export const podiumEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, _config, cursor): Promise<EventTriggerPollResult> {
    const token = String(ctx.auth.apiKey || ctx.auth.accessToken || '')
    if (!token) throw new EventTriggerPollError('auth', 'Podium credential has no API token', 401)

    const baseline = cursor === null || cursor === undefined
    const parsed = typeof cursor === 'object' && cursor !== null ? (cursor as { lastId?: unknown }) : {}
    const lastId = typeof parsed.lastId === 'string' ? parsed.lastId : ''

    const response = await fetchWithoutRedirects(`${PODIUM_BASE}/v1/messages?limit=${EVENT_TRIGGER_MAX_EVENTS_PER_POLL * 2}`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      signal: ctx.signal ?? AbortSignal.timeout(20_000),
    })
    const body = await readBoundedJson<unknown>(response)
    throwForProviderStatus('Podium', response, body, { notFoundIsPermanent: true })
    if (baseline) {
      return { events: [], nextCursor: { lastId: getBaselineCursorId(body, ['data']) || getBaselineCursorId(body, ['messages']) || getBaselineCursorId(body, []) } }
    }
    const { events } = parsePodiumMessagesResponse(body, { lastId })
    const nextCursor = events.length > 0 ? events[events.length - 1].cursor : { lastId }
    return { events, nextCursor }
  },
}
