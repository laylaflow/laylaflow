// Freshdesk "new ticket" event trigger provider.
//
// GET /api/v2/tickets returns tickets newest-first as a bare array. Auth
// is HTTP Basic with the api_key as the username and an empty password.
// The subdomain comes from the credential's `site` field. We use the
// ticket id (numeric, sortable) as the cursor.
//
// Baseline (cursor null): read one bounded page, save its newest record ID,
// and emit nothing. The next poll therefore sees only records after creation.
//
// Payload: ticket id, subject, status, priority, created_at, updated_at.
// Never carries the Freshdesk API key or subdomain.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { EVENT_TRIGGER_MAX_EVENTS_PER_POLL } from '../helpers'
import { throwForProviderStatus, getBaselineCursorId } from './shared'

const MAX_STRING_CHARS = 4_000

export interface FreshdeskTicketsCursor {
  lastId: string
}

function freshdeskBase(ctx: { auth: Record<string, unknown> }): string {
  const site = String((ctx.auth as Record<string, unknown>).site || (ctx.auth as Record<string, unknown>).subdomain || '')
  if (!site) return ''
  // Accept either a bare subdomain ("acme"), a host ("acme.freshdesk.com"),
  // or a full URL ("https://acme.freshdesk.com"); normalize to an https URL.
  const trimmed = site.trim().replace(/\/+$/, '')
  if (/^https?:\/\//i.test(trimmed)) return trimmed
  if (/^[\w-]+\.freshdesk\.com$/i.test(trimmed)) return `https://${trimmed}`
  if (/^[\w-]+$/i.test(trimmed)) return `https://${trimmed}.freshdesk.com`
  return `https://${trimmed}`
}

/** Parse a Freshdesk tickets-list response against the cursor. Exported for tests. */
export function parseFreshdeskTicketsResponse(
  body: unknown,
  cursor: FreshdeskTicketsCursor,
): { events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] } {
  const tickets = Array.isArray(body) ? body as Record<string, unknown>[] : []
  const seen = new Set<string>([cursor.lastId])
  const candidates: { id: string; numericId: number; ticket: Record<string, unknown> }[] = []
  for (const raw of tickets) {
    if (!raw || typeof raw !== 'object') continue
    const ticket = raw as Record<string, unknown>
    const id = typeof ticket.id === 'number'
      ? String(ticket.id)
      : (typeof ticket.id === 'string' ? ticket.id : '')
    if (!id || seen.has(id)) continue
    const numericId = Number(id)
    if (!Number.isFinite(numericId)) continue
    if (cursor.lastId && numericId <= Number(cursor.lastId)) continue
    candidates.push({ id, numericId, ticket })
  }
  // Oldest first — Freshdesk ticket ids are monotonic numerics.
  candidates.sort((a, b) => a.numericId - b.numericId)
  const batch = candidates.slice(0, EVENT_TRIGGER_MAX_EVENTS_PER_POLL)
  const events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] = []
  for (const candidate of batch) {
    const ticket = candidate.ticket
    const truncate = (value: unknown): string => {
      if (typeof value !== 'string') return ''
      return value.length > MAX_STRING_CHARS ? value.slice(0, MAX_STRING_CHARS - 1) + '…' : value
    }
    events.push({
      id: candidate.id,
      payload: {
        id: candidate.id,
        subject: truncate(ticket.subject),
        status: typeof ticket.status === 'number' ? ticket.status : null,
        priority: typeof ticket.priority === 'number' ? ticket.priority : null,
        createdAt: typeof ticket.created_at === 'string' ? ticket.created_at : '',
        updatedAt: typeof ticket.updated_at === 'string' ? ticket.updated_at : '',
      },
      cursor: { lastId: candidate.id },
    })
  }
  return { events }
}

export const freshdeskTicketsEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, _config, cursor): Promise<EventTriggerPollResult> {
    const apiKey = String(ctx.auth.apiKey || ctx.auth.username || '')
    if (!apiKey) throw new EventTriggerPollError('auth', 'Freshdesk credential has no API key', 401)
    const base = freshdeskBase(ctx)
    if (!base) throw new EventTriggerPollError('permanent', 'Freshdesk trigger needs the subdomain on the credential (set "site")')

    const baseline = cursor === null || cursor === undefined
    const parsed = typeof cursor === 'object' && cursor !== null ? (cursor as { lastId?: unknown }) : {}
    const lastId = typeof parsed.lastId === 'string' ? parsed.lastId : ''

    const params = new URLSearchParams({
      per_page: String(EVENT_TRIGGER_MAX_EVENTS_PER_POLL * 2),
      order_by: 'created_at',
      order_type: 'desc',
    })
    const response = await fetchWithoutRedirects(`${base}/api/v2/tickets?${params.toString()}`, {
      method: 'GET',
      headers: {
        Authorization: 'Basic ' + Buffer.from(`${apiKey}:`).toString('base64'),
        Accept: 'application/json',
      },
      signal: ctx.signal ?? AbortSignal.timeout(20_000),
    })
    const body = await readBoundedJson<unknown>(response)
    throwForProviderStatus('Freshdesk', response, body, { notFoundIsPermanent: true })
    if (baseline) {
      return { events: [], nextCursor: { lastId: getBaselineCursorId(body, [], 'id', true) } }
    }
    const { events } = parseFreshdeskTicketsResponse(body, { lastId })
    const nextCursor = events.length > 0 ? events[events.length - 1].cursor : { lastId }
    return { events, nextCursor }
  },
}
