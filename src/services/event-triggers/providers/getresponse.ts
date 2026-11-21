// GetResponse "new subscriber" event trigger provider.
//
// GET /v3/contacts supports page/perPage and sort[createdOn]=DESC. Scan
// older pages until the prior contact id is found. Auth uses the
// `X-Auth-Token: api-key {token}` header.
//
// The first poll snapshots the newest page without emitting historical contacts.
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
        createdOn: typeof contact.createdOn === 'string' ? contact.createdOn : (typeof contact.created_at === 'string' ? contact.created_at : ''),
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

    const allContacts: Record<string, unknown>[] = []
    let foundCursor = !lastId
    let lastPageWasFull = false
    let totalCount = 0
    for (let page = 1; page <= (baseline ? 1 : 20); page++) {
      const query = new URLSearchParams({ perPage: '1000', page: String(page), 'sort[createdOn]': 'desc' })
      const response = await fetchWithoutRedirects(`${GETRESPONSE_BASE}/v3/contacts?${query.toString()}`, {
        method: 'GET',
        headers: { 'X-Auth-Token': `api-key ${token}`, Accept: 'application/json' },
        signal: ctx.signal ?? AbortSignal.timeout(20_000),
      })
      const body = await readBoundedJson<unknown>(response)
      throwForProviderStatus('GetResponse', response, body, { notFoundIsPermanent: true })
      const rows = Array.isArray(body) ? body as Record<string, unknown>[] : []
      allContacts.push(...rows)
      if (lastId && rows.some(contact => contact && String(contact.contactId) === lastId)) {
        foundCursor = true
        break
      }
      const totalHeader = Number(response.headers.get('TotalCount'))
      if (Number.isFinite(totalHeader) && totalHeader >= 0) totalCount = totalHeader
      lastPageWasFull = rows.length >= 1000
      if (baseline || !lastPageWasFull || (totalCount > 0 && page * 1000 >= totalCount)) break
    }

    if (!baseline && lastId && !foundCursor && lastPageWasFull && (!totalCount || 20 * 1000 < totalCount)) {
      throw new EventTriggerPollError('server', 'GetResponse contact backlog exceeds the bounded pagination window; retrying without advancing the cursor')
    }
    const { events } = parseGetResponseContactsResponse(allContacts, { lastId }, baseline ? Number.POSITIVE_INFINITY : undefined)
    if (baseline) {
      return { events: [], nextCursor: events.length > 0 ? events[events.length - 1].cursor : { lastId } }
    }
    const nextCursor = events.length > 0 ? events[events.length - 1].cursor : { lastId }
    return { events, nextCursor }
  },
}
