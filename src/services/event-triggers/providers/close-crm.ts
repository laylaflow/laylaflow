// Close CRM "new lead" event trigger provider.
//
// GET /api/v1/lead/?_limit=N returns leads newest-first (Close's default
// sort is by date_created desc). We use the lead id (string `lead_...`) as
// the cursor; Close lead ids are unique random strings and the API returns
// newest-first so we reverse the page to deliver oldest-first and skip the
// id we have already seen. Auth is HTTP Basic with the api_key as the
// username and an empty password.
//
// Baseline (cursor null): cursor at "now", nothing fires, no API call — a
// new trigger never replays the workspace's existing leads.
//
// Payload: lead id, name, status label, created date, company name, contacts.
// Never carries the Close API key.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { EVENT_TRIGGER_MAX_EVENTS_PER_POLL } from '../helpers'
import { selectEventsAfterCursor, throwForProviderStatus } from './shared'

const CLOSE_BASE = 'https://api.close.com/api/v1'
const MAX_NAME_CHARS = 200

export interface CloseCrmCursor {
  lastId: string
}

/** Parse a Close leads-list response against the cursor. Exported for tests. */
export function parseCloseCrmLeadsResponse(
  body: unknown,
  cursor: CloseCrmCursor,
  limit = EVENT_TRIGGER_MAX_EVENTS_PER_POLL,
): { events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] } {
  const data = (body && typeof body === 'object' ? (body as Record<string, unknown>).data : null) as Record<string, unknown>[] | null
  if (!Array.isArray(data)) return { events: [] }
  const seen = new Set<string>()
  const candidates: { id: string; lead: Record<string, unknown> }[] = []
  for (const raw of data) {
    if (!raw || typeof raw !== 'object') continue
    const lead = raw as Record<string, unknown>
    const id = typeof lead.id === 'string' ? lead.id : ''
    if (!id || seen.has(id)) continue
    seen.add(id)

    candidates.push({ id, lead })
  }
  // Close returns newest-first; reverse to oldest-first.
  candidates.reverse()
  const batch = selectEventsAfterCursor(candidates, cursor.lastId, limit)
  const events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] = []
  for (const candidate of batch) {
    const lead = candidate.lead
    const truncate = (value: unknown): string => {
      if (typeof value !== 'string') return ''
      return value.length > MAX_NAME_CHARS ? value.slice(0, MAX_NAME_CHARS - 1) + '…' : value
    }
    const contacts = Array.isArray(lead.contacts) ? (lead.contacts as Record<string, unknown>[]).map(c => ({
      name: truncate(c.name),
      email: Array.isArray(c.emails) ? (c.emails as Record<string, unknown>[]).map(e => typeof e.email === 'string' ? e.email : '') : [],
    })) : []
    events.push({
      id: candidate.id,
      payload: {
        id: candidate.id,
        name: truncate(lead.name),
        statusLabel: lead.status && typeof lead.status === 'object' && typeof (lead.status as Record<string, unknown>).label === 'string'
          ? truncate((lead.status as Record<string, unknown>).label)
          : '',
        statusId: lead.status && typeof lead.status === 'object' && typeof (lead.status as Record<string, unknown>).id === 'string'
          ? (lead.status as Record<string, unknown>).id as string
          : '',
        companyName: typeof lead.company_name === 'string' ? truncate(lead.company_name) : '',
        contacts,
        dateCreated: typeof lead.date_created === 'string' ? lead.date_created : '',
      },
      cursor: { lastId: candidate.id },
    })
  }
  return { events }
}

export const closeCrmEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, _config, cursor): Promise<EventTriggerPollResult> {
    const apiKey = String(ctx.auth.apiKey || ctx.auth.username || '')
    if (!apiKey) throw new EventTriggerPollError('auth', 'Close CRM credential has no API key', 401)

    const baseline = cursor === null || cursor === undefined

    const parsed = typeof cursor === 'object' && cursor !== null ? (cursor as { lastId?: unknown }) : {}
    const lastId = typeof parsed.lastId === 'string' ? parsed.lastId : ''

    const response = await fetchWithoutRedirects(`${CLOSE_BASE}/lead/?_limit=${EVENT_TRIGGER_MAX_EVENTS_PER_POLL * 2}&_sort=date_created`, {
      method: 'GET',
      headers: { Authorization: 'Basic ' + Buffer.from(`${apiKey}:`).toString('base64'), Accept: 'application/json' },
      signal: ctx.signal ?? AbortSignal.timeout(20_000),
    })
    const body = await readBoundedJson<unknown>(response)
    throwForProviderStatus('Close CRM', response, body, { notFoundIsPermanent: true })
    const { events } = parseCloseCrmLeadsResponse(body, { lastId }, baseline ? Number.POSITIVE_INFINITY : undefined)
    if (baseline) {
      return { events: [], nextCursor: events.length > 0 ? events[events.length - 1].cursor : { lastId } }
    }
    const nextCursor = events.length > 0 ? events[events.length - 1].cursor : { lastId }
    return { events, nextCursor }
  },
}
