import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { readBoundedJson } from '@/services/http-utils'
import { clampPageSize } from './pagination'

/**
 * Zendesk Support connector. Signs in with an agent email and API token (basic auth, "email/token" plus the token).
 * Tickets API: https://developer.zendesk.com/api-reference/ticketing/tickets/tickets/
 * The subdomain is checked before it becomes part of the host, so the credential is only ever sent to zendesk.com.
 */
const SUBDOMAIN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/
const TAG = /^[A-Za-z0-9_:.-]{1,80}$/
export const ZENDESK_STATUSES = ['new', 'open', 'pending', 'hold', 'solved']
export const ZENDESK_PRIORITIES = ['low', 'normal', 'high', 'urgent']
export const ZENDESK_TYPES = ['problem', 'incident', 'question', 'task']
const EMAIL = /^[^\s@,;<>()]{1,64}@[^\s@,;<>()]{1,255}\.[^\s@,;<>()]{2,63}$/
const MAX_TAGS = 20
const MAX_SEARCH_CHARS = 500
const MAX_COMMENT_OUT = 4_000
const MAX_COMMENT_CHARS = 60_000
const MAX_DESCRIPTION_CHARS = 10_000

function readTarget(input: Record<string, unknown>): { host: string; id: number; subdomain: string } | { error: string } {
  const subdomain = typeof input.subdomain === 'string' ? input.subdomain.trim().toLowerCase() : ''
  if (!SUBDOMAIN.test(subdomain)) return { error: 'subdomain must be your Zendesk subdomain, for example "acme" for acme.zendesk.com' }
  const id = Number(input.ticket_id)
  if (!Number.isSafeInteger(id) || id < 1) return { error: 'ticket_id must be a ticket number' }
  return { host: `https://${subdomain}.zendesk.com`, id, subdomain }
}

function authHeader(ctx: ConnectorContext): string | null {
  let { username, password } = ctx.auth
  if ((!username || !password) && ctx.auth.apiKey) {
    const raw = String(ctx.auth.apiKey)
    const separator = raw.indexOf(':')
    if (separator > 0) { username = raw.slice(0, separator); password = raw.slice(separator + 1) }
  }
  if (!username || !password) return null
  // Zendesk API tokens are used as "<email>/token" with the token as the password.
  const user = username.endsWith('/token') ? username : `${username}/token`
  return `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`
}

async function readBody(response: Response): Promise<Record<string, unknown>> {
  const raw = await readBoundedJson<unknown>(response)
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {}
}

function failure(response: Response, body: Record<string, unknown>): ConnectorResponse {
  const detail = typeof body.error === 'string' ? body.error : (body.error && typeof body.error === 'object' && typeof (body.error as Record<string, unknown>).message === 'string' ? (body.error as Record<string, unknown>).message as string : '')
  const description = typeof body.description === 'string' ? body.description : ''
  const message = detail || description
  return { data: null, error: message ? `Zendesk: ${message}` : `Zendesk API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
}

function ticketOut(ticket: Record<string, unknown>, subdomain: string): Record<string, unknown> {
  const description = typeof ticket.description === 'string' ? ticket.description : ''
  return {
    id: ticket.id, subject: ticket.subject ?? '', description: description.slice(0, MAX_DESCRIPTION_CHARS), status: ticket.status, priority: ticket.priority ?? null,
    tags: Array.isArray(ticket.tags) ? ticket.tags : [], requesterId: ticket.requester_id ?? null, createdAt: ticket.created_at, updatedAt: ticket.updated_at,
    url: `https://${subdomain}.zendesk.com/agent/tickets/${String(ticket.id)}`,
  }
}


/** The Zendesk host for an operation that is not about one ticket. */
function readHost(input: Record<string, unknown>): { host: string; subdomain: string } | { error: string } {
  const subdomain = typeof input.subdomain === 'string' ? input.subdomain.trim().toLowerCase() : ''
  if (!SUBDOMAIN.test(subdomain)) return { error: 'subdomain must be your Zendesk subdomain, for example "acme" for acme.zendesk.com' }
  return { host: `https://${subdomain}.zendesk.com`, subdomain }
}

/** Parse a tag list: array or comma-separated text. */
function readTags(value: unknown): { tags: string[] } | { error: string } {
  if (value === undefined || value === null || value === '') return { tags: [] }
  const list = Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : null
  if (!list || list.length > MAX_TAGS) return { error: `tags must be a list of at most ${MAX_TAGS} tags` }
  const tags = list.map(t => (typeof t === 'string' ? t.trim() : '')).filter(Boolean)
  if (tags.some(t => !TAG.test(t))) return { error: 'Tags may only use letters, numbers, underscores, dashes, dots and colons' }
  return { tags }
}

/** One authenticated Zendesk call. */
async function zendeskCall(ctx: ConnectorContext, url: string, init: { method: string; body?: unknown } = { method: 'GET' }): Promise<{ ok: true; body: Record<string, unknown> } | { ok: false; response: ConnectorResponse }> {
  const auth = authHeader(ctx)
  if (!auth) return { ok: false, response: { data: null, error: 'A Zendesk agent email and API token are required' } }
  try {
    const response = await fetchWithoutRedirects(url, {
      method: init.method,
      headers: { Authorization: auth, Accept: 'application/json', ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      signal: ctx.signal ?? AbortSignal.timeout(30000),
    })
    const body = await readBody(response)
    if (!response.ok) return { ok: false, response: failure(response, body) }
    return { ok: true, body }
  } catch (err) {
    return { ok: false, response: { data: null, error: err instanceof Error ? err.message : 'Zendesk request failed' } }
  }
}

const clip = (value: unknown, max: number): string => (typeof value === 'string' ? (value.length > max ? value.slice(0, max - 1) + '…' : value) : '')

const zendeskConnector: ConnectorDefinition = {
  key: 'zendesk',
  name: 'Zendesk',
  operations: {
    get_ticket: {
      name: 'Get Ticket',
      description: 'Read a ticket',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const auth = authHeader(ctx)
        if (!auth) return { data: null, error: 'A Zendesk agent email and API token are required' }
        const target = readTarget(input)
        if ('error' in target) return { data: null, error: target.error }
        try {
          const response = await fetchWithoutRedirects(`${target.host}/api/v2/tickets/${target.id}.json`, { method: 'GET', headers: { Authorization: auth, Accept: 'application/json' }, signal: ctx.signal ?? AbortSignal.timeout(30000) })
          const body = await readBody(response)
          if (!response.ok) return failure(response, body)
          if (!body.ticket || typeof body.ticket !== 'object') return { data: null, error: 'Zendesk returned an invalid ticket' }
          return { data: ticketOut(body.ticket as Record<string, unknown>, target.subdomain) }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Zendesk request failed' }
        }
      },
    },
    update_ticket: {
      name: 'Update Ticket',
      description: 'Add a reply or internal note, and change status, priority or tags. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const auth = authHeader(ctx)
        if (!auth) return { data: null, error: 'A Zendesk agent email and API token are required' }
        const target = readTarget(input)
        if ('error' in target) return { data: null, error: target.error }

        const ticket: Record<string, unknown> = {}
        const comment = typeof input.comment === 'string' ? input.comment.trim() : ''
        if (comment) ticket.comment = { body: comment.length > MAX_COMMENT_CHARS ? `${comment.slice(0, MAX_COMMENT_CHARS)}\n\n(shortened)` : comment, public: input.public === true }
        if (input.status !== undefined && input.status !== '') {
          if (typeof input.status !== 'string' || !ZENDESK_STATUSES.includes(input.status)) return { data: null, error: `status must be one of ${ZENDESK_STATUSES.join(', ')}` }
          ticket.status = input.status
        }
        if (input.priority !== undefined && input.priority !== '') {
          if (typeof input.priority !== 'string' || !ZENDESK_PRIORITIES.includes(input.priority)) return { data: null, error: `priority must be one of ${ZENDESK_PRIORITIES.join(', ')}` }
          ticket.priority = input.priority
        }
        if (input.add_tags !== undefined && input.add_tags !== null && input.add_tags !== '') {
          if (!Array.isArray(input.add_tags) || input.add_tags.length > MAX_TAGS) return { data: null, error: `add_tags must be a list of at most ${MAX_TAGS} tags` }
          const tags = input.add_tags.map(t => (typeof t === 'string' ? t.trim() : ''))
          if (tags.some(t => !TAG.test(t))) return { data: null, error: 'Tags may only use letters, numbers, underscores, dashes, dots and colons' }
          if (tags.length) ticket.additional_tags = tags
        }
        if (!Object.keys(ticket).length) return { data: null, error: 'Nothing to update: add a comment, status, priority or tags' }

        try {
          const response = await fetchWithoutRedirects(`${target.host}/api/v2/tickets/${target.id}.json`, {
            method: 'PUT', headers: { Authorization: auth, 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify({ ticket }), signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const body = await readBody(response)
          if (!response.ok) return failure(response, body)
          const out = body.ticket && typeof body.ticket === 'object' ? ticketOut(body.ticket as Record<string, unknown>, target.subdomain) : { id: target.id }
          return { data: { ...out, commentAdded: Boolean(ticket.comment), commentPublic: Boolean(ticket.comment) && input.public === true } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Zendesk request failed' }
        }
      },
    },
    create_ticket: {
      name: 'Create Ticket',
      description: 'Open a new ticket for a requester. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const target = readHost(input)
        if ('error' in target) return { data: null, error: target.error }
        const subject = typeof input.subject === 'string' ? input.subject.trim() : ''
        const description = typeof input.description === 'string' ? input.description.trim() : ''
        if (!subject) return { data: null, error: 'The ticket needs a subject' }
        if (!description) return { data: null, error: 'The ticket needs a description' }
        const ticket: Record<string, unknown> = {
          subject: subject.slice(0, 250),
          comment: { body: description.length > MAX_COMMENT_CHARS ? `${description.slice(0, MAX_COMMENT_CHARS)}\n\n(shortened)` : description, public: input.public !== false },
        }
        const email = typeof input.requester_email === 'string' ? input.requester_email.trim() : ''
        if (email) {
          if (!EMAIL.test(email)) return { data: null, error: 'requester_email is not a valid email address' }
          ticket.requester = { email, ...(typeof input.requester_name === 'string' && input.requester_name.trim() ? { name: input.requester_name.trim().slice(0, 200) } : {}) }
        }
        if (input.status !== undefined && input.status !== '') {
          if (typeof input.status !== 'string' || !ZENDESK_STATUSES.includes(input.status)) return { data: null, error: `status must be one of ${ZENDESK_STATUSES.join(', ')}` }
          ticket.status = input.status
        }
        if (input.priority !== undefined && input.priority !== '') {
          if (typeof input.priority !== 'string' || !ZENDESK_PRIORITIES.includes(input.priority)) return { data: null, error: `priority must be one of ${ZENDESK_PRIORITIES.join(', ')}` }
          ticket.priority = input.priority
        }
        if (input.type !== undefined && input.type !== '') {
          if (typeof input.type !== 'string' || !ZENDESK_TYPES.includes(input.type)) return { data: null, error: `type must be one of ${ZENDESK_TYPES.join(', ')}` }
          ticket.type = input.type
        }
        const tags = readTags(input.tags)
        if ('error' in tags) return { data: null, error: tags.error }
        if (tags.tags.length) ticket.tags = tags.tags
        // An external ID lets a team find the ticket again and avoid opening a duplicate for the same source record.
        if (typeof input.external_id === 'string' && input.external_id.trim()) ticket.external_id = input.external_id.trim().slice(0, 200)
        const r = await zendeskCall(ctx, `${target.host}/api/v2/tickets.json`, { method: 'POST', body: { ticket } })
        if (!r.ok) return r.response
        const created = r.body.ticket && typeof r.body.ticket === 'object' ? r.body.ticket as Record<string, unknown> : null
        if (!created) return { data: null, error: 'Zendesk returned an invalid ticket' }
        return { data: { ...ticketOut(created, target.subdomain), created: true } }
      },
    },
    search_tickets: {
      name: 'Search Tickets',
      description: 'Search tickets with Zendesk search syntax, for example "status<solved requester:ada@example.com"',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const target = readHost(input)
        if ('error' in target) return { data: null, error: target.error }
        const query = typeof input.query === 'string' ? input.query.trim() : ''
        if (!query) return { data: null, error: 'query is required' }
        if (query.length > MAX_SEARCH_CHARS) return { data: null, error: `query must be at most ${MAX_SEARCH_CHARS} characters` }
        const page = input.page === undefined || input.page === '' ? 1 : Number(input.page)
        if (!Number.isSafeInteger(page) || page < 1 || page > 10) return { data: null, error: 'page must be a number from 1 to 10 (Zendesk search returns at most 1000 results)' }
        const params = new URLSearchParams({
          query: /(^|\s)type:/.test(query) ? query : `type:ticket ${query}`,
          sort_by: 'created_at', sort_order: 'desc',
          per_page: String(clampPageSize(input.max_results, { fallback: 25, max: 100 })),
          page: String(page),
        })
        const r = await zendeskCall(ctx, `${target.host}/api/v2/search.json?${params.toString()}`)
        if (!r.ok) return r.response
        const results = Array.isArray(r.body.results) ? r.body.results as Array<Record<string, unknown>> : []
        const tickets = results.filter(t => t && typeof t === 'object' && (t.result_type === undefined || t.result_type === 'ticket')).map(t => ticketOut(t, target.subdomain))
        return { data: { tickets, count: typeof r.body.count === 'number' ? r.body.count : tickets.length, hasMore: typeof r.body.next_page === 'string' && r.body.next_page !== '', nextPage: typeof r.body.next_page === 'string' && r.body.next_page ? page + 1 : null } }
      },
    },
    list_comments: {
      name: 'List Ticket Comments',
      description: 'Read the conversation on a ticket, public replies and internal notes',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const target = readTarget(input)
        if ('error' in target) return { data: null, error: target.error }
        const params = new URLSearchParams({ 'page[size]': String(clampPageSize(input.max_results, { fallback: 50, max: 100 })) })
        if (typeof input.cursor === 'string' && input.cursor && input.cursor.length <= 500) params.set('page[after]', input.cursor)
        const r = await zendeskCall(ctx, `${target.host}/api/v2/tickets/${target.id}/comments.json?${params.toString()}`)
        if (!r.ok) return r.response
        const comments = (Array.isArray(r.body.comments) ? r.body.comments as Array<Record<string, unknown>> : []).map(c => ({
          id: c.id, authorId: c.author_id ?? null, body: clip(c.plain_body ?? c.body, MAX_COMMENT_OUT), public: c.public === true, createdAt: c.created_at,
          channel: c.via && typeof c.via === 'object' ? (c.via as Record<string, unknown>).channel ?? null : null,
          attachmentCount: Array.isArray(c.attachments) ? c.attachments.length : 0,
        }))
        const meta = r.body.meta && typeof r.body.meta === 'object' ? r.body.meta as Record<string, unknown> : {}
        const hasMore = meta.has_more === true
        return { data: { comments, count: comments.length, hasMore, nextCursor: hasMore && typeof meta.after_cursor === 'string' ? meta.after_cursor : null } }
      },
    },
    search_users: {
      name: 'Search Users',
      description: 'Find people by email address or name',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const target = readHost(input)
        if ('error' in target) return { data: null, error: target.error }
        const query = typeof input.query === 'string' ? input.query.trim() : ''
        if (!query) return { data: null, error: 'query is required (an email address or a name)' }
        if (query.length > MAX_SEARCH_CHARS) return { data: null, error: `query must be at most ${MAX_SEARCH_CHARS} characters` }
        const r = await zendeskCall(ctx, `${target.host}/api/v2/users/search.json?${new URLSearchParams({ query, per_page: String(clampPageSize(input.max_results, { fallback: 25, max: 100 })) }).toString()}`)
        if (!r.ok) return r.response
        const users = (Array.isArray(r.body.users) ? r.body.users as Array<Record<string, unknown>> : []).map(u => ({
          id: u.id, name: u.name ?? '', email: u.email ?? '', role: u.role ?? '', organizationId: u.organization_id ?? null, active: u.active !== false, suspended: u.suspended === true,
        }))
        return { data: { users, count: users.length } }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    // The subdomain is not part of the credential, so only check that sign-in details exist.
    return authHeader(ctx) !== null
  },
}

export default zendeskConnector
