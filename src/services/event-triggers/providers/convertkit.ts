// ConvertKit (Kit) "new subscriber" event trigger provider.
//
// GET /v4/subscribers?api_secret=... returns subscribers newest-first
// (Kit's default sort is by created_at desc). We use the subscriber id
// (numeric, sortable) as the cursor.
//
// Baseline (cursor null): cursor at "now", nothing fires, no API call — a
// new trigger never replays the account's existing subscribers.
//
// Payload: subscriber id, email, first name, state, signup timestamp.
// Never carries the ConvertKit API secret.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { EVENT_TRIGGER_MAX_EVENTS_PER_POLL } from '../helpers'
import { throwForProviderStatus } from './shared'

const CONVERTKIT_BASE = 'https://api.kit.com/v4'
const MAX_FIELD_CHARS = 200

export interface ConvertKitCursor {
  lastId: string
}

/** Parse a ConvertKit subscribers-list response against the cursor. Exported for tests. */
export function parseConvertKitSubscribersResponse(
  body: unknown,
  cursor: ConvertKitCursor,
): { events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] } {
  const data = (body && typeof body === 'object' ? (body as Record<string, unknown>).subscribers : null) as Record<string, unknown>[] | null
  if (!Array.isArray(data)) return { events: [] }
  const seen = new Set<string>([cursor.lastId])
  const candidates: { id: string; numericId: number; sub: Record<string, unknown> }[] = []
  for (const raw of data) {
    if (!raw || typeof raw !== 'object') continue
    const sub = raw as Record<string, unknown>
    const id = typeof sub.id === 'number' ? String(sub.id) : (typeof sub.id === 'string' ? sub.id : '')
    if (!id || seen.has(id)) continue
    if (cursor.lastId && id === cursor.lastId) continue
    const numericId = Number(id)
    if (!Number.isFinite(numericId)) continue
    candidates.push({ id, numericId, sub })
  }
  // Oldest first.
  candidates.sort((a, b) => a.numericId - b.numericId)
  const batch = candidates.slice(0, EVENT_TRIGGER_MAX_EVENTS_PER_POLL)
  const events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] = []
  for (const candidate of batch) {
    const sub = candidate.sub
    const email = typeof sub.email_address === 'string' ? sub.email_address : ''
    events.push({
      id: candidate.id,
      payload: {
        id: candidate.id,
        emailAddress: email.length > MAX_FIELD_CHARS ? email.slice(0, MAX_FIELD_CHARS - 1) + '…' : email,
        firstName: typeof sub.first_name === 'string' ? sub.first_name : '',
        state: typeof sub.state === 'string' ? sub.state : '',
        signupTime: typeof sub.created_at === 'string' ? sub.created_at : '',
      },
      cursor: { lastId: candidate.id },
    })
  }
  return { events }
}

export const convertkitEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, _config, cursor): Promise<EventTriggerPollResult> {
    const apiKey = String(ctx.auth.apiKey || '')
    if (!apiKey) throw new EventTriggerPollError('auth', 'ConvertKit credential has no API secret', 401)

    // Baseline: cursor at "now", nothing fires, nothing is fetched.
    if (cursor === null || cursor === undefined) {
      return { events: [], nextCursor: { lastId: '' } }
    }

    const parsed = typeof cursor === 'object' && cursor !== null ? (cursor as { lastId?: unknown }) : {}
    const lastId = typeof parsed.lastId === 'string' ? parsed.lastId : ''

    const response = await fetchWithoutRedirects(`${CONVERTKIT_BASE}/subscribers?api_secret=${encodeURIComponent(apiKey)}&per_page=${EVENT_TRIGGER_MAX_EVENTS_PER_POLL * 2}`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: ctx.signal ?? AbortSignal.timeout(20_000),
    })
    const body = await readBoundedJson<unknown>(response)
    throwForProviderStatus('ConvertKit', response, body)
    const { events } = parseConvertKitSubscribersResponse(body, { lastId })
    const nextCursor = events.length > 0 ? events[events.length - 1].cursor : { lastId }
    return { events, nextCursor }
  },
}
