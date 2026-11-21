// MailerLite "new subscriber" event trigger provider.
//
// GET /api/subscribers?limit=N returns subscribers newest-first (MailerLite
// sorts by created_at desc). We use the subscriber id (string) as the
// cursor — MailerLite subscriber ids are unique and the API returns
// newest-first so we reverse the page to deliver oldest-first and skip the
// id we have already seen. Auth uses the `X-Auth-Token` header.
//
// Baseline (cursor null): cursor at "now", nothing fires, no API call — a
// new trigger never replays the account's existing subscribers.
//
// Payload: subscriber id, email, status, source, created at. Never carries
// the MailerLite API token.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { EVENT_TRIGGER_MAX_EVENTS_PER_POLL } from '../helpers'
import { selectEventsAfterCursor, throwForProviderStatus } from './shared'

const MAILERLITE_BASE = 'https://connect.mailerlite.com'
const MAX_EMAIL_CHARS = 200

export interface MailerLiteCursor {
  lastId: string
}

/** Parse a MailerLite subscribers-list response against the cursor. Exported for tests. */
export function parseMailerLiteSubscribersResponse(
  body: unknown,
  cursor: MailerLiteCursor,
  limit = EVENT_TRIGGER_MAX_EVENTS_PER_POLL,
): { events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] } {
  const data = (body && typeof body === 'object' ? (body as Record<string, unknown>).data : null) as Record<string, unknown>[] | null
  if (!Array.isArray(data)) return { events: [] }
  const seen = new Set<string>()
  const candidates: { id: string; sub: Record<string, unknown> }[] = []
  for (const raw of data) {
    if (!raw || typeof raw !== 'object') continue
    const sub = raw as Record<string, unknown>
    const id = typeof sub.id === 'string' ? sub.id : (typeof sub.id === 'number' ? String(sub.id) : '')
    if (!id || seen.has(id)) continue
    seen.add(id)

    candidates.push({ id, sub })
  }
  // MailerLite returns newest-first; reverse to oldest-first.
  candidates.reverse()
  const batch = selectEventsAfterCursor(candidates, cursor.lastId, limit)
  const events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] = []
  for (const candidate of batch) {
    const sub = candidate.sub
    const email = typeof sub.email === 'string' ? sub.email : ''
    events.push({
      id: candidate.id,
      payload: {
        id: candidate.id,
        emailAddress: email.length > MAX_EMAIL_CHARS ? email.slice(0, MAX_EMAIL_CHARS - 1) + '…' : email,
        status: typeof sub.status === 'string' ? sub.status : '',
        source: typeof sub.source === 'string' ? sub.source : '',
        createdAt: typeof sub.created_at === 'string' ? sub.created_at : '',
      },
      cursor: { lastId: candidate.id },
    })
  }
  return { events }
}

export const mailerliteEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, _config, cursor): Promise<EventTriggerPollResult> {
    const token = String(ctx.auth.apiKey || ctx.auth.accessToken || '')
    if (!token) throw new EventTriggerPollError('auth', 'MailerLite credential has no API token', 401)

    const baseline = cursor === null || cursor === undefined

    const parsed = typeof cursor === 'object' && cursor !== null ? (cursor as { lastId?: unknown }) : {}
    const lastId = typeof parsed.lastId === 'string' ? parsed.lastId : ''

    const response = await fetchWithoutRedirects(`${MAILERLITE_BASE}/api/subscribers?limit=${EVENT_TRIGGER_MAX_EVENTS_PER_POLL * 2}`, {
      method: 'GET',
      headers: { 'X-Auth-Token': token, Accept: 'application/json' },
      signal: ctx.signal ?? AbortSignal.timeout(20_000),
    })
    const body = await readBoundedJson<unknown>(response)
    throwForProviderStatus('MailerLite', response, body, { notFoundIsPermanent: true })
    const { events } = parseMailerLiteSubscribersResponse(body, { lastId }, baseline ? Number.POSITIVE_INFINITY : undefined)
    if (baseline) {
      return { events: [], nextCursor: events.length > 0 ? events[events.length - 1].cursor : { lastId } }
    }
    const nextCursor = events.length > 0 ? events[events.length - 1].cursor : { lastId }
    return { events, nextCursor }
  },
}
