// Zendesk "new ticket" event trigger provider.
//
// GET /api/v2/tickets with cursor pagination, newest ticket id first (sort=-id). Ticket ids only ever
// increase, so the cursor is the highest delivered id. We page until a page contains an id at or below the
// cursor (or the pages run out, capped at MAX_PAGES), then deliver the unseen tickets oldest first.
//
// The subdomain is trigger config (it is not part of the Zendesk credential) and is checked before it becomes
// part of the host, so the credential is only ever sent to zendesk.com. Sign-in is an agent email plus API
// token, the same as the connector operations.
//
// Baseline (cursor null): read one ticket, remember the newest id, fire nothing, so a new trigger never replays
// the queue. Payload fields are whitelisted; never auth material.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { EVENT_TRIGGER_MAX_EVENTS_PER_POLL } from '../helpers'
import { throwForProviderStatus } from './shared'

const PAGE_SIZE = 100
const MAX_PAGES = 5
const MAX_TEXT = 4_000
const SUBDOMAIN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/

export interface ZendeskCursor {
  lastId: string
}

export const isZendeskSubdomain = (value: unknown): value is string => typeof value === 'string' && SUBDOMAIN.test(value.trim().toLowerCase())

const idValue = (id: string): bigint => BigInt(id)

/** Basic auth header from "email" + token, or an "email:token" api key. Null when sign-in details are missing. */
function zendeskAuth(auth: Record<string, unknown>): string | null {
  let username = typeof auth.username === 'string' ? auth.username : ''
  let password = typeof auth.password === 'string' ? auth.password : ''
  if ((!username || !password) && typeof auth.apiKey === 'string') {
    const separator = auth.apiKey.indexOf(':')
    if (separator > 0) { username = auth.apiKey.slice(0, separator); password = auth.apiKey.slice(separator + 1) }
  }
  if (!username || !password) return null
  const user = username.endsWith('/token') ? username : `${username}/token`
  return `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`
}

const clip = (value: unknown, max = MAX_TEXT): string => (typeof value === 'string' ? (value.length > max ? value.slice(0, max - 1) + '…' : value) : '')

/** Parse tickets (any order) against the cursor. Exported for fixture tests; no network here. */
export function parseZendeskTickets(
  tickets: unknown,
  subdomain: string,
  cursor: ZendeskCursor,
): { events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] } {
  const rows = Array.isArray(tickets) ? (tickets as Record<string, unknown>[]) : []
  const after = idValue(cursor.lastId)
  const seen = new Set<string>()
  const candidates: { id: string; ticket: Record<string, unknown> }[] = []
  for (const raw of rows) {
    if (!raw || typeof raw !== 'object') continue
    const id = typeof raw.id === 'number' ? String(raw.id) : typeof raw.id === 'string' ? raw.id : ''
    if (!/^\d{1,18}$/.test(id) || seen.has(id) || idValue(id) <= after) continue
    seen.add(id)
    candidates.push({ id, ticket: raw })
  }
  candidates.sort((a, b) => (idValue(a.id) < idValue(b.id) ? -1 : idValue(a.id) > idValue(b.id) ? 1 : 0))
  const events = candidates.slice(0, EVENT_TRIGGER_MAX_EVENTS_PER_POLL).map(({ id, ticket }) => ({
    id,
    payload: {
      id,
      subject: clip(ticket.subject, 1000),
      description: clip(ticket.description),
      status: typeof ticket.status === 'string' ? ticket.status : '',
      priority: typeof ticket.priority === 'string' ? ticket.priority : null,
      type: typeof ticket.type === 'string' ? ticket.type : null,
      channel: ticket.via && typeof ticket.via === 'object' && typeof (ticket.via as Record<string, unknown>).channel === 'string' ? (ticket.via as Record<string, unknown>).channel : '',
      requesterId: typeof ticket.requester_id === 'number' ? ticket.requester_id : null,
      assigneeId: typeof ticket.assignee_id === 'number' ? ticket.assignee_id : null,
      tags: Array.isArray(ticket.tags) ? ticket.tags.filter((t): t is string => typeof t === 'string').slice(0, 30) : [],
      createdAt: typeof ticket.created_at === 'string' ? ticket.created_at : '',
      updatedAt: typeof ticket.updated_at === 'string' ? ticket.updated_at : '',
      url: `https://${subdomain}.zendesk.com/agent/tickets/${id}`,
    },
    cursor: { lastId: id } as ZendeskCursor,
  }))
  return { events }
}

export const zendeskEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, config, cursor): Promise<EventTriggerPollResult> {
    const auth = zendeskAuth(ctx.auth as Record<string, unknown>)
    if (!auth) throw new EventTriggerPollError('auth', 'Zendesk credential needs an agent email and API token', 401)
    const subdomain = typeof config.subdomain === 'string' ? config.subdomain.trim().toLowerCase() : ''
    if (!isZendeskSubdomain(subdomain)) throw new EventTriggerPollError('permanent', 'Zendesk trigger needs your subdomain, for example "acme" for acme.zendesk.com')

    const baseline = cursor === null || cursor === undefined
    let lastId = '0'
    if (!baseline) {
      const parsed = typeof cursor === 'object' && cursor !== null ? (cursor as { lastId?: unknown }) : {}
      if (typeof parsed.lastId !== 'string' || !/^\d{1,18}$/.test(parsed.lastId)) {
        throw new EventTriggerPollError('permanent', 'Stored Zendesk cursor is unreadable; re-save the trigger to reset it')
      }
      lastId = parsed.lastId
    }

    const rows: unknown[] = []
    let after = ''
    for (let page = 0; page < (baseline ? 1 : MAX_PAGES); page++) {
      const params = new URLSearchParams({ 'page[size]': baseline ? '1' : String(PAGE_SIZE), sort: '-id' })
      if (after) params.set('page[after]', after)
      const response = await fetchWithoutRedirects(`https://${subdomain}.zendesk.com/api/v2/tickets.json?${params.toString()}`, {
        method: 'GET',
        headers: { Authorization: auth, Accept: 'application/json' },
        signal: ctx.signal ?? AbortSignal.timeout(20_000),
      })
      const body = await readBoundedJson<Record<string, unknown>>(response)
      throwForProviderStatus('Zendesk', response, body, { notFoundIsPermanent: true })
      const pageRows = Array.isArray(body?.tickets) ? (body.tickets as Array<Record<string, unknown>>) : []
      rows.push(...pageRows)
      const meta = body?.meta && typeof body.meta === 'object' ? (body.meta as Record<string, unknown>) : {}
      const reachedSeen = pageRows.some(t => {
        const id = typeof t?.id === 'number' ? String(t.id) : ''
        return id !== '' && idValue(id) <= idValue(lastId)
      })
      after = meta.has_more === true && typeof meta.after_cursor === 'string' ? meta.after_cursor : ''
      if (!after || reachedSeen) break
    }

    if (baseline) {
      const first = rows[0] as { id?: unknown } | undefined
      return { events: [], nextCursor: { lastId: typeof first?.id === 'number' ? String(first.id) : '0' } satisfies ZendeskCursor }
    }
    const { events } = parseZendeskTickets(rows, subdomain, { lastId })
    return { events, nextCursor: events.length > 0 ? events[events.length - 1].cursor : { lastId } }
  },
}
