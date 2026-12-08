// Intercom "new conversation" event trigger provider.
//
// GET /conversations?per_page=60 returns conversations newest-first. We
// use the conversation id (string numeric, sortable) as the cursor.
//
// Baseline (cursor null): cursor at "now", nothing fires, no API call — a
// new trigger never replays the workspace's existing conversations.
//
// Payload: conversation id, state, created_at, updated_at, contact id,
// source type, channel. Never carries the Intercom token.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { EVENT_TRIGGER_MAX_EVENTS_PER_POLL } from '../helpers'
import { throwForProviderStatus } from './shared'

const INTERCOM_BASE = 'https://api.intercom.io'
const INTERCOM_VERSION = '2.10'

export interface IntercomCursor {
  lastId: string
}

/** Parse an Intercom conversations-list response against the cursor. Exported for tests. */
export function parseIntercomConversationsResponse(
  body: unknown,
  cursor: IntercomCursor,
): { events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] } {
  const data = (body && typeof body === 'object' ? (body as Record<string, unknown>).conversations : null) as Record<string, unknown>[] | null
  if (!Array.isArray(data)) return { events: [] }
  const seen = new Set<string>([cursor.lastId])
  const candidates: { id: string; numericId: number; conv: Record<string, unknown> }[] = []
  for (const raw of data) {
    if (!raw || typeof raw !== 'object') continue
    const conv = raw as Record<string, unknown>
    const id = typeof conv.id === 'string' ? conv.id : (typeof conv.id === 'number' ? String(conv.id) : '')
    if (!id || seen.has(id)) continue
    if (cursor.lastId && id === cursor.lastId) continue
    const numericId = Number(id)
    if (!Number.isFinite(numericId)) continue
    candidates.push({ id, numericId, conv })
  }
  // Oldest first.
  candidates.sort((a, b) => a.numericId - b.numericId)
  const batch = candidates.slice(0, EVENT_TRIGGER_MAX_EVENTS_PER_POLL)
  const events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] = []
  for (const candidate of batch) {
    const conv = candidate.conv
    const contacts = conv.contacts && typeof conv.contacts === 'object' ? (conv.contacts as Record<string, unknown>) : {}
    const source = conv.source && typeof conv.source === 'object' ? (conv.source as Record<string, unknown>) : {}
    events.push({
      id: candidate.id,
      payload: {
        id: candidate.id,
        state: typeof conv.state === 'string' ? conv.state : '',
        createdAt: typeof conv.created_at === 'number' ? conv.created_at : null,
        updatedAt: typeof conv.updated_at === 'number' ? conv.updated_at : null,
        contactId: typeof contacts.id === 'string' ? contacts.id : (typeof contacts.id === 'number' ? String(contacts.id) : ''),
        sourceType: typeof source.type === 'string' ? source.type : '',
        channel: typeof source.delivered_as === 'string' ? source.delivered_as : '',
      },
      cursor: { lastId: candidate.id },
    })
  }
  return { events }
}

export const intercomEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, _config, cursor): Promise<EventTriggerPollResult> {
    const token = String(ctx.auth.accessToken || ctx.auth.apiKey || '')
    if (!token) throw new EventTriggerPollError('auth', 'Intercom credential has no access token', 401)

    // Baseline: cursor at "now", nothing fires, nothing is fetched.
    if (cursor === null || cursor === undefined) {
      return { events: [], nextCursor: { lastId: '' } }
    }

    const parsed = typeof cursor === 'object' && cursor !== null ? (cursor as { lastId?: unknown }) : {}
    const lastId = typeof parsed.lastId === 'string' ? parsed.lastId : ''

    const response = await fetchWithoutRedirects(`${INTERCOM_BASE}/conversations?per_page=60&order=desc&sort=created_at`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}`, 'Intercom-Version': INTERCOM_VERSION, Accept: 'application/json' },
      signal: ctx.signal ?? AbortSignal.timeout(20_000),
    })
    const body = await readBoundedJson<unknown>(response)
    throwForProviderStatus('Intercom', response, body)
    const { events } = parseIntercomConversationsResponse(body, { lastId })
    const nextCursor = events.length > 0 ? events[events.length - 1].cursor : { lastId }
    return { events, nextCursor }
  },
}
