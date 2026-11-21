// GetResponse "new subscriber" event trigger provider.
//
// GET /v3/contacts?perPage=N returns contacts newest-first (GetResponse's
// default sort is by createdTime desc). We use the contact id (string
// `contactId`) as the cursor — GetResponse contact ids are unique; the
// API returns newest-first so we reverse the page to deliver oldest-first
// and skip the id we have already seen. Auth uses the
// `X-Auth-Token: api-key {token}` header.
//
// Baseline (cursor null): cursor at "now", nothing fires, no API call — a
// new trigger never replays the account's existing contacts.
//
// Payload: contact id, email, name, campaign id, origin, created time.
// Never carries the GetResponse API key.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { EVENT_TRIGGER_MAX_EVENTS_PER_POLL } from '../helpers'
import { selectEventsAfterCursor, throwForProviderStatus } from './shared'

const GETRESPONSE_BASE = 'https://api.getresponse.com'
const MAX_NAME_CHARS = 200
const MAX_EMAIL_CHARS = 200

export interface GetResponseCursor {
  lastId: string
}

/** Parse a GetResponse contacts-list response against the cursor. Exported for tests. */
export function parseGetResponseContactsResponse(
  body: unknown,
  cursor: GetResponseCursor,
  limit = EVENT_TRIGGER_MAX_EVENTS_PER_POLL,
): { events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] } {
  const rows = Array.isArray(body) ? (body as Record<string, unknown>[]) : []
  const seen = new Set<string>()
  const candidates: { id: string; contact: Record<string, unknown> }[] = []
  for (const raw of rows) {
    if (!raw || typeof raw !== 'object') continue
    const contact = raw as Record<string, unknown>
    const id = typeof contact.contactId === 'string' ? contact.contactId : (typeof contact.contactId === 'number' ? String(contact.contactId) : '')
    if (!id || seen.has(id)) continue
    seen.add(id)

    candidates.push({ id, contact })
  }
  // GetResponse returns newest-first; reverse to oldest-first.
  candidates.reverse()
  const batch = selectEventsAfterCursor(candidates, cursor.lastId, limit)
  const events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] = []
  for (const candidate of batch) {
    const contact = candidate.contact
    const truncate = (value: unknown, cap = MAX_NAME_CHARS): string => {
      if (typeof value !== 'string') return ''
      return value.length > cap ? value.slice(0, cap - 1) + '…' : value
    }
    const email = typeof contact.email === 'string' ? contact.email : ''
    events.push({
      id: candidate.id,
      payload: {
        id: candidate.id,
        email: truncate(email, MAX_EMAIL_CHARS),
        name: truncate(contact.name),
        campaignId: typeof contact.campaignId === 'string' ? contact.campaignId : (typeof contact.campaign === 'object' && contact.campaign !== null && typeof (contact.campaign as Record<string, unknown>).campaignId === 'string' ? (contact.campaign as Record<string, unknown>).campaignId as string : ''),
        origin: typeof contact.origin === 'string' ? contact.origin : '',
        createdTime: typeof contact.createdTime === 'string' ? contact.createdTime : '',
      },
      cursor: { lastId: candidate.id },
    })
  }
  return { events }
}

export const getResponseEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, _config, cursor): Promise<EventTriggerPollResult> {
    const token = String(ctx.auth.apiKey || ctx.auth.accessToken || '')
    if (!token) throw new EventTriggerPollError('auth', 'GetResponse credential has no API key', 401)

    const baseline = cursor === null || cursor === undefined

    const parsed = typeof cursor === 'object' && cursor !== null ? (cursor as { lastId?: unknown }) : {}
    const lastId = typeof parsed.lastId === 'string' ? parsed.lastId : ''

    const response = await fetchWithoutRedirects(`${GETRESPONSE_BASE}/v3/contacts?perPage=${EVENT_TRIGGER_MAX_EVENTS_PER_POLL * 2}`, {
      method: 'GET',
      headers: { 'X-Auth-Token': `api-key ${token}`, Accept: 'application/json' },
      signal: ctx.signal ?? AbortSignal.timeout(20_000),
    })
    const body = await readBoundedJson<unknown>(response)
    throwForProviderStatus('GetResponse', response, body, { notFoundIsPermanent: true })
    const { events } = parseGetResponseContactsResponse(body, { lastId }, baseline ? Number.POSITIVE_INFINITY : undefined)
    if (baseline) {
      return { events: [], nextCursor: events.length > 0 ? events[events.length - 1].cursor : { lastId } }
    }
    const nextCursor = events.length > 0 ? events[events.length - 1].cursor : { lastId }
    return { events, nextCursor }
  },
}
