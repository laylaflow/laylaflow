import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { readBoundedJson } from '@/services/http-utils'

/**
 * Freshdesk connector. Signs in with the agent's API key (basic auth, the key as the user name and "X" as the password).
 * Tickets API: https://developers.freshdesk.com/api/#tickets
 * The domain is checked before it becomes part of the host, so the key is only ever sent to freshdesk.com.
 * Freshdesk replaces a ticket's tags on update, so new tags are merged into the current ones first.
 */
const DOMAIN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/
const TAG = /^[^\s,;<>"'`]{1,80}$/
export const FRESHDESK_STATUSES: Record<string, number> = { open: 2, pending: 3, resolved: 4, closed: 5 }
export const FRESHDESK_PRIORITIES: Record<string, number> = { low: 1, medium: 2, high: 3, urgent: 4 }
const STATUS_NAMES = Object.fromEntries(Object.entries(FRESHDESK_STATUSES).map(([k, v]) => [v, k]))
const PRIORITY_NAMES = Object.fromEntries(Object.entries(FRESHDESK_PRIORITIES).map(([k, v]) => [v, k]))
const MAX_TAGS = 20
const MAX_BODY_CHARS = 60_000
const MAX_DESCRIPTION_CHARS = 10_000

function readTarget(input: Record<string, unknown>): { host: string; id: number; domain: string } | { error: string } {
  const domain = typeof input.domain === 'string' ? input.domain.trim().toLowerCase() : ''
  if (!DOMAIN.test(domain)) return { error: 'domain must be your Freshdesk domain, for example "acme" for acme.freshdesk.com' }
  const id = Number(input.ticket_id)
  if (!Number.isSafeInteger(id) || id < 1) return { error: 'ticket_id must be a ticket number' }
  return { host: `https://${domain}.freshdesk.com`, id, domain }
}

function authHeader(ctx: ConnectorContext): string | null {
  const key = ctx.auth.apiKey || ctx.auth.username
  if (!key) return null
  return `Basic ${Buffer.from(`${String(key)}:X`).toString('base64')}`
}

async function readBody(response: Response): Promise<Record<string, unknown>> {
  const raw = await readBoundedJson<unknown>(response)
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {}
}

function failure(response: Response, body: Record<string, unknown>): ConnectorResponse {
  const message = typeof body.description === 'string' ? body.description : typeof body.message === 'string' ? body.message : ''
  return { data: null, error: message ? `Freshdesk: ${message}` : `Freshdesk API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
}

function ticketOut(ticket: Record<string, unknown>, domain: string): Record<string, unknown> {
  const text = typeof ticket.description_text === 'string' ? ticket.description_text : typeof ticket.description === 'string' ? ticket.description : ''
  return {
    id: ticket.id, subject: ticket.subject ?? '', description: text.slice(0, MAX_DESCRIPTION_CHARS),
    status: STATUS_NAMES[Number(ticket.status)] ?? String(ticket.status ?? ''), priority: PRIORITY_NAMES[Number(ticket.priority)] ?? null,
    tags: Array.isArray(ticket.tags) ? ticket.tags : [], requesterId: ticket.requester_id ?? null, createdAt: ticket.created_at, updatedAt: ticket.updated_at,
    url: `https://${domain}.freshdesk.com/a/tickets/${String(ticket.id)}`,
  }
}

async function call(ctx: ConnectorContext, auth: string, method: string, url: string, payload?: unknown): Promise<{ response: Response; body: Record<string, unknown> }> {
  const response = await fetchWithoutRedirects(url, {
    method, headers: { Authorization: auth, Accept: 'application/json', ...(payload ? { 'Content-Type': 'application/json' } : {}) },
    body: payload ? JSON.stringify(payload) : undefined, signal: ctx.signal ?? AbortSignal.timeout(30000),
  })
  return { response, body: await readBody(response) }
}

const freshdeskConnector: ConnectorDefinition = {
  key: 'freshdesk',
  name: 'Freshdesk',
  operations: {
    get_ticket: {
      name: 'Get Ticket',
      description: 'Read a ticket',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const auth = authHeader(ctx)
        if (!auth) return { data: null, error: 'A Freshdesk API key is required' }
        const target = readTarget(input)
        if ('error' in target) return { data: null, error: target.error }
        try {
          const { response, body } = await call(ctx, auth, 'GET', `${target.host}/api/v2/tickets/${target.id}`)
          if (!response.ok) return failure(response, body)
          if (body.id === undefined) return { data: null, error: 'Freshdesk returned an invalid ticket' }
          return { data: ticketOut(body, target.domain) }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Freshdesk request failed' }
        }
      },
    },
    update_ticket: {
      name: 'Update Ticket',
      description: 'Add a reply or private note, and change status, priority or tags. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const auth = authHeader(ctx)
        if (!auth) return { data: null, error: 'A Freshdesk API key is required' }
        const target = readTarget(input)
        if ('error' in target) return { data: null, error: target.error }

        const fields: Record<string, unknown> = {}
        const text = typeof input.comment === 'string' ? input.comment.trim() : ''
        if (input.status !== undefined && input.status !== '') {
          if (typeof input.status !== 'string' || !(input.status in FRESHDESK_STATUSES)) return { data: null, error: `status must be one of ${Object.keys(FRESHDESK_STATUSES).join(', ')}` }
          fields.status = FRESHDESK_STATUSES[input.status]
        }
        if (input.priority !== undefined && input.priority !== '') {
          if (typeof input.priority !== 'string' || !(input.priority in FRESHDESK_PRIORITIES)) return { data: null, error: `priority must be one of ${Object.keys(FRESHDESK_PRIORITIES).join(', ')}` }
          fields.priority = FRESHDESK_PRIORITIES[input.priority]
        }
        let newTags: string[] = []
        if (input.add_tags !== undefined && input.add_tags !== null && input.add_tags !== '') {
          if (!Array.isArray(input.add_tags) || input.add_tags.length > MAX_TAGS) return { data: null, error: `add_tags must be a list of at most ${MAX_TAGS} tags` }
          newTags = input.add_tags.map(t => (typeof t === 'string' ? t.trim() : ''))
          if (newTags.some(t => !TAG.test(t))) return { data: null, error: 'Tags may not contain spaces, commas, semicolons or quotes' }
        }
        if (!text && !Object.keys(fields).length && !newTags.length) return { data: null, error: 'Nothing to update: add a comment, status, priority or tags' }

        try {
          // Comment first: if a later field update fails, the person sees what was already done.
          let commentAdded = false
          if (text) {
            const body = text.length > MAX_BODY_CHARS ? `${text.slice(0, MAX_BODY_CHARS)}\n\n(shortened)` : text
            const isPublic = input.public === true
            const { response, body: res } = await call(ctx, auth, 'POST', `${target.host}/api/v2/tickets/${target.id}/${isPublic ? 'reply' : 'notes'}`, isPublic ? { body } : { body, private: true })
            if (!response.ok) return failure(response, res)
            commentAdded = true
          }
          let out: Record<string, unknown> = { id: target.id }
          if (Object.keys(fields).length || newTags.length) {
            if (newTags.length) {
              const current = await call(ctx, auth, 'GET', `${target.host}/api/v2/tickets/${target.id}`)
              if (!current.response.ok) return { ...failure(current.response, current.body), retryable: false, ...(commentAdded ? { error: `The comment was added, but the tags could not be read: ${failure(current.response, current.body).error}` } : {}) }
              const existing = Array.isArray(current.body.tags) ? current.body.tags.filter((t): t is string => typeof t === 'string') : []
              fields.tags = [...new Set([...existing, ...newTags])]
            }
            const { response, body } = await call(ctx, auth, 'PUT', `${target.host}/api/v2/tickets/${target.id}`, fields)
            if (!response.ok) {
              const f = failure(response, body)
              return { data: null, error: commentAdded ? `The comment was added, but the ticket could not be updated: ${f.error}` : f.error, retryable: false }
            }
            out = ticketOut(body, target.domain)
          }
          return { data: { ...out, commentAdded, commentPublic: commentAdded && input.public === true } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Freshdesk request failed' }
        }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    // The domain is not part of the credential, so only check that a key exists.
    return authHeader(ctx) !== null
  },
}

export default freshdeskConnector
