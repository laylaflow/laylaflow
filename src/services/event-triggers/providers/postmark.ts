// Postmark "new bounce" event trigger provider.
//
// Postmark lists bounces via GET /bounces ordered by bounced_at desc.
// We use the bounce id (numeric, sortable) as the cursor.
//
// Baseline (cursor null): cursor at "now", nothing fires, no API call — a
// new trigger never replays existing bounces.
//
// Payload: bounce id, email, subject, type, bouncedAt, dumpAvailable.
// Never carries the Postmark server token.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { EVENT_TRIGGER_MAX_EVENTS_PER_POLL } from '../helpers'
import { throwForProviderStatus } from './shared'

const POSTMARK_BASE = 'https://api.postmarkapp.com'

export interface PostmarkCursor {
  lastId: string
}

/** Parse a Postmark bounces-list response against the cursor. Exported for tests. */
export function parsePostmarkBouncesResponse(
  body: unknown,
  cursor: PostmarkCursor,
): { events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] } {
  const bounces = (body && typeof body === 'object' ? (body as Record<string, unknown>).Bounces : null) as Record<string, unknown>[] | null
  if (!Array.isArray(bounces)) return { events: [] }
  const seen = new Set<string>([cursor.lastId])
  const candidates: { id: string; numericId: number; bounce: Record<string, unknown> }[] = []
  for (const raw of bounces) {
    if (!raw || typeof raw !== 'object') continue
    const bounce = raw as Record<string, unknown>
    const id = typeof bounce.ID === 'number' ? String(bounce.ID) : ''
    if (!id || seen.has(id)) continue
    if (cursor.lastId && id === cursor.lastId) continue
    const numericId = Number(id)
    if (!Number.isFinite(numericId)) continue
    candidates.push({ id, numericId, bounce })
  }
  // Oldest first.
  candidates.sort((a, b) => a.numericId - b.numericId)
  const batch = candidates.slice(0, EVENT_TRIGGER_MAX_EVENTS_PER_POLL)
  const events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] = []
  for (const candidate of batch) {
    const bounce = candidate.bounce
    events.push({
      id: candidate.id,
      payload: {
        id: candidate.id,
        email: typeof bounce.Email === 'string' ? bounce.Email : '',
        subject: typeof bounce.Subject === 'string' ? bounce.Subject : '',
        type: typeof bounce.Type === 'string' ? bounce.Type : '',
        typeCode: typeof bounce.TypeCode === 'number' ? bounce.TypeCode : null,
        bouncedAt: typeof bounce.BouncedAt === 'string' ? bounce.BouncedAt : '',
        dumpAvailable: Boolean(bounce.DumpAvailable),
        inactive: Boolean(bounce.Inactive),
        canActivate: Boolean(bounce.CanActivate),
      },
      cursor: { lastId: candidate.id },
    })
  }
  return { events }
}

export const postmarkEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, config, cursor): Promise<EventTriggerPollResult> {
    const token = String(ctx.auth.apiKey || ctx.auth.accessToken || '')
    if (!token) throw new EventTriggerPollError('auth', 'Postmark credential has no server token', 401)

    // Baseline: cursor at "now", nothing fires, nothing is fetched.
    if (cursor === null || cursor === undefined) {
      return { events: [], nextCursor: { lastId: '' } }
    }

    const parsed = typeof cursor === 'object' && cursor !== null ? (cursor as { lastId?: unknown }) : {}
    const lastId = typeof parsed.lastId === 'string' ? parsed.lastId : ''

    const limit = Math.min(Math.max(Math.trunc(Number(config.count || 50)), 1), 500)
    const response = await fetchWithoutRedirects(`${POSTMARK_BASE}/bounces?count=${limit}&offset=0`, {
      method: 'GET',
      headers: { 'X-Postmark-Server-Token': token, Accept: 'application/json' },
      signal: ctx.signal ?? AbortSignal.timeout(20_000),
    })
    const body = await readBoundedJson<unknown>(response)
    throwForProviderStatus('Postmark', response, body, { notFoundIsPermanent: true })
    const { events } = parsePostmarkBouncesResponse(body, { lastId })
    const nextCursor = events.length > 0 ? events[events.length - 1].cursor : { lastId }
    return { events, nextCursor }
  },
}
