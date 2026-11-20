import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { readBoundedJson } from '@/services/http-utils'

/**
 * Zendesk Support connector. Signs in with an agent email and API token (basic auth, "email/token" plus the token).
 * Tickets API: https://developer.zendesk.com/api-reference/ticketing/tickets/tickets/
 * The subdomain is checked before it becomes part of the host, so the credential is only ever sent to zendesk.com.
 */
const SUBDOMAIN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/
const TAG = /^[A-Za-z0-9_:.-]{1,80}$/
export const ZENDESK_STATUSES = ['new', 'open', 'pending', 'hold', 'solved']
export const ZENDESK_PRIORITIES = ['low', 'normal', 'high', 'urgent']
const MAX_TAGS = 20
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
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    // The subdomain is not part of the credential, so only check that sign-in details exist.
    return authHeader(ctx) !== null
  },
}

export default zendeskConnector
