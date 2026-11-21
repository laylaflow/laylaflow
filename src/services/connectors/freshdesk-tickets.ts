import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * Freshdesk Tickets connector — complements the core freshdesk connector
 * with a focused ticket surface (list, get, create, update, conversations,
 * notes, agents). Auth is the Freshdesk API key in HTTP Basic auth with
 * the key as the username and "X" as the password (Freshdesk's convention).
 * The subdomain (e.g. "acme" for acme.freshdesk.com) is read from the
 * credential's site/subdomain field with a per-operation input fallback.
 * API: https://developers.freshdesk.com/api/#tickets
 */
const DOMAIN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/

function freshdeskToken(ctx: ConnectorContext): string {
  return String(ctx.auth.apiKey || ctx.auth.username || '')
}

function freshdeskAuth(token: string): string {
  return `Basic ${Buffer.from(`${token}:X`).toString('base64')}`
}

function freshdeskSubdomain(ctx: ConnectorContext, input: Record<string, unknown>): string {
  const value = input.subdomain || input.domain || (ctx.auth as Record<string, unknown>).site || (ctx.auth as Record<string, unknown>).subdomain
  return typeof value === 'string' ? value.trim().toLowerCase() : ''
}

function freshdeskHost(subdomain: string): string | { error: string } {
  if (!DOMAIN.test(subdomain)) {
    return { error: 'subdomain must be your Freshdesk subdomain, for example "acme" for acme.freshdesk.com (credential site field or operation input)' }
  }
  return `https://${subdomain}.freshdesk.com`
}

function freshdeskHeaders(auth: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Authorization: auth, Accept: 'application/json' }
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function freshdeskError(data: unknown, status: number): string {
  const root = data as Record<string, unknown> | null
  if (!root) return `Freshdesk API error ${status}`
  const description = root.description
  if (typeof description === 'string' && description) return description
  const message = root.message
  if (typeof message === 'string' && message) return message
  const errors = root.errors
  if (Array.isArray(errors) && errors.length > 0 && typeof errors[0] === 'object') {
    const first = (errors[0] as Record<string, unknown>).message
    if (typeof first === 'string' && first) return first
  }
  return `Freshdesk API error ${status}`
}

const freshdeskTicketsConnector: ConnectorDefinition = {
  key: 'freshdesk_tickets',
  name: 'Freshdesk Tickets',
  operations: {
    list_tickets: {
      name: 'List Tickets',
      description: 'List Freshdesk tickets; use the search endpoint for status, priority, and advanced filter expressions',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = freshdeskToken(ctx)
        if (!token) return { data: null, error: 'A Freshdesk API key is required' }
        const subdomain = freshdeskSubdomain(ctx, input)
        const host = freshdeskHost(subdomain)
        if (typeof host !== 'string') return { data: null, error: host.error }

        const page = input.page === undefined ? 1 : Number(input.page)
        if (!Number.isInteger(page) || page < 1) return { data: null, error: 'page must be a positive integer' }
        const limit = clampPageSize(input.per_page ?? input.limit ?? 30, { fallback: 30, max: 100 })
        const filterParts: string[] = []

        if (input.status !== undefined) {
          const status = Number(input.status)
          if (!Number.isInteger(status) || status < 2 || status > 5) return { data: null, error: 'status must be one of Freshdesk ticket status codes 2–5' }
          filterParts.push('status:' + status)
        }
        if (input.priority !== undefined) {
          const priority = Number(input.priority)
          if (!Number.isInteger(priority) || priority < 1 || priority > 4) return { data: null, error: 'priority must be 1–4' }
          filterParts.push('priority:' + priority)
        }
        if (input.filter_query !== undefined) {
          const filterQuery = String(input.filter_query).trim().replace(/^"|"$/g, '')
          if (!filterQuery || filterQuery.length > 512 || /[\r\n"]/.test(filterQuery)) {
            return { data: null, error: 'filter_query must be a valid Freshdesk filter expression of at most 512 characters without line breaks or double quotes' }
          }
          filterParts.push('(' + filterQuery + ')')
        }

        const searchMode = filterParts.length > 0
        if (searchMode) {
          if (page > 10) return { data: null, error: 'Freshdesk ticket search supports pages 1–10' }
          if (input.company_id || input.requester_id || input.email) {
            return { data: null, error: 'company_id, requester_id, and email are list filters; use filter_query for fields supported by Freshdesk ticket search' }
          }
          if (input.order_by || input.order_type || input.include) {
            return { data: null, error: 'order_by, order_type, and include are not supported by the Freshdesk ticket search endpoint' }
          }
        } else if (page > 300) {
          return { data: null, error: 'Freshdesk ticket listing supports pages 1–300' }
        }

        const params = new URLSearchParams()
        let path: string
        if (searchMode) {
          const query = filterParts.join(' AND ')
          if (query.length > 512) return { data: null, error: 'combined Freshdesk search query exceeds 512 characters' }
          params.set('query', '"' + query + '"')
          params.set('page', String(page))
          path = '/api/v2/search/tickets'
        } else {
          params.set('per_page', String(limit))
          params.set('page', String(page))
          if (input.company_id) params.set('company_id', String(input.company_id))
          if (input.requester_id) params.set('requester_id', String(input.requester_id))
          if (input.email) params.set('email', String(input.email))
          if (input.order_by) {
            const orderBy = String(input.order_by)
            if (!['created_at', 'due_by', 'updated_at', 'status'].includes(orderBy)) {
              return { data: null, error: 'order_by must be created_at, due_by, updated_at, or status' }
            }
            params.set('order_by', orderBy)
          }
          if (input.order_type !== undefined) {
            if (input.order_type !== 'asc' && input.order_type !== 'desc') return { data: null, error: 'order_type must be asc or desc' }
            params.set('order_type', input.order_type)
          }
          if (Array.isArray(input.include)) {
            const includes = input.include.map(value => String(value))
            if (includes.some(value => !['stats', 'requester', 'company', 'description'].includes(value))) {
              return { data: null, error: 'include supports stats, requester, company, and description' }
            }
            params.set('include', includes.join(','))
          }
          path = '/api/v2/tickets'
        }

        try {
          const response = await fetchWithoutRedirects(host + path + '?' + params.toString(), {
            method: 'GET',
            headers: freshdeskHeaders(freshdeskAuth(token)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: freshdeskError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          if (searchMode) {
            const root = data && typeof data === 'object' && !Array.isArray(data) ? data as Record<string, unknown> : {}
            const results = Array.isArray(root.results) ? root.results : []
            const total = typeof root.total === 'number' ? root.total : null
            return { data: { tickets: results, total, page, nextPage: results.length === 30 && page < 10 ? page + 1 : null } }
          }
          const arr = Array.isArray(data) ? data : data && typeof data === 'object' && Array.isArray((data as Record<string, unknown>).tickets) ? (data as Record<string, unknown>).tickets as unknown[] : []
          return { data: { tickets: arr, page, nextPage: arr.length === limit && page < 300 ? page + 1 : null } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Freshdesk request failed' }
        }
      },
    },
    get_ticket: {
      name: 'Get Ticket',
      description: 'Retrieve a single Freshdesk ticket by id',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = freshdeskToken(ctx)
        if (!token) return { data: null, error: 'A Freshdesk API key is required' }
        const subdomain = freshdeskSubdomain(ctx, input)
        const host = freshdeskHost(subdomain)
        if (typeof host !== 'string') return { data: null, error: host.error }
        const ticketId = Number(input.ticket_id || input.id)
        if (!Number.isSafeInteger(ticketId) || ticketId < 1) return { data: null, error: 'ticket_id must be a positive integer' }
        try {
          const response = await fetchWithoutRedirects(`${host}/api/v2/tickets/${ticketId}`, {
            method: 'GET',
            headers: freshdeskHeaders(freshdeskAuth(token)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: freshdeskError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { ticket: data } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Freshdesk request failed' }
        }
      },
    },
    create_ticket: {
      name: 'Create Ticket',
      description: 'Create a Freshdesk ticket. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = freshdeskToken(ctx)
        if (!token) return { data: null, error: 'A Freshdesk API key is required' }
        const subdomain = freshdeskSubdomain(ctx, input)
        const host = freshdeskHost(subdomain)
        if (typeof host !== 'string') return { data: null, error: host.error }
        const subject = String(input.subject || '')
        if (!subject) return { data: null, error: 'subject is required' }
        const description = String(input.description || '')
        if (!description) return { data: null, error: 'description is required' }
        const email = String(input.email || '')
        const requesterId = String(input.requester_id || '')
        if (!email && !requesterId) return { data: null, error: 'email or requester_id is required to identify the requester' }
        if (requesterId && (!Number.isSafeInteger(Number(requesterId)) || Number(requesterId) < 1)) return { data: null, error: 'requester_id must be a positive integer' }
        const body: Record<string, unknown> = { subject, description }
        if (email) body.email = email
        if (requesterId) body.requester_id = Number(requesterId)
        if (input.name) body.name = String(input.name)
        if (input.phone) body.phone = String(input.phone)
        if (input.priority !== undefined) { const priority = Number(input.priority); if (!Number.isInteger(priority) || priority < 1 || priority > 4) return { data: null, error: 'priority must be 1–4' }; body.priority = priority }
        if (input.status !== undefined) { const status = Number(input.status); if (!Number.isInteger(status) || status < 2 || status > 5) return { data: null, error: 'status must be 2–5' }; body.status = status }
        if (input.group_id !== undefined) {
          const groupId = Number(input.group_id)
          if (!Number.isSafeInteger(groupId) || groupId < 1) return { data: null, error: 'group_id must be a positive integer' }
          body.group_id = groupId
        }
        if (input.responder_id !== undefined) {
          const responderId = Number(input.responder_id)
          if (!Number.isSafeInteger(responderId) || responderId < 1) return { data: null, error: 'responder_id must be a positive integer' }
          body.responder_id = responderId
        }
        if (input.type) body.type = String(input.type)
        if (input.tags && Array.isArray(input.tags)) body.tags = input.tags
        if (Array.isArray(input.cc_emails)) body.cc_emails = input.cc_emails
        try {
          const response = await fetchWithoutRedirects(`${host}/api/v2/tickets`, {
            method: 'POST',
            headers: freshdeskHeaders(freshdeskAuth(token), true),
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: freshdeskError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { ticket: data } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Freshdesk request failed' }
        }
      },
    },
    update_ticket: {
      name: 'Update Ticket',
      description: 'Update a Freshdesk ticket by id. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = freshdeskToken(ctx)
        if (!token) return { data: null, error: 'A Freshdesk API key is required' }
        const subdomain = freshdeskSubdomain(ctx, input)
        const host = freshdeskHost(subdomain)
        if (typeof host !== 'string') return { data: null, error: host.error }
        const ticketId = Number(input.ticket_id || input.id)
        if (!Number.isSafeInteger(ticketId) || ticketId < 1) return { data: null, error: 'ticket_id must be a positive integer' }
        const body: Record<string, unknown> = {}
        if (input.subject !== undefined) body.subject = String(input.subject)
        if (input.description !== undefined) body.description = String(input.description)
        if (input.priority !== undefined) { const priority = Number(input.priority); if (!Number.isInteger(priority) || priority < 1 || priority > 4) return { data: null, error: 'priority must be 1–4' }; body.priority = priority }
        if (input.status !== undefined) { const status = Number(input.status); if (!Number.isInteger(status) || status < 2 || status > 5) return { data: null, error: 'status must be 2–5' }; body.status = status }
        if (input.responder_id !== undefined) {
          const responderId = Number(input.responder_id)
          if (!Number.isSafeInteger(responderId) || responderId < 1) return { data: null, error: 'responder_id must be a positive integer' }
          body.responder_id = responderId
        }
        if (input.group_id !== undefined) {
          const groupId = Number(input.group_id)
          if (!Number.isSafeInteger(groupId) || groupId < 1) return { data: null, error: 'group_id must be a positive integer' }
          body.group_id = groupId
        }
        if (input.type !== undefined) body.type = String(input.type)
        if (Array.isArray(input.tags)) body.tags = input.tags
        if (Object.keys(body).length === 0) return { data: null, error: 'at least one updatable field is required (subject, description, priority, status, responder_id, group_id, type, tags)' }
        try {
          const response = await fetchWithoutRedirects(`${host}/api/v2/tickets/${ticketId}`, {
            method: 'PUT',
            headers: freshdeskHeaders(freshdeskAuth(token), true),
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: freshdeskError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { ticket: data } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Freshdesk request failed' }
        }
      },
    },
    list_conversations: {
      name: 'List Conversations',
      description: 'List conversations (replies and notes) on a Freshdesk ticket',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = freshdeskToken(ctx)
        if (!token) return { data: null, error: 'A Freshdesk API key is required' }
        const subdomain = freshdeskSubdomain(ctx, input)
        const host = freshdeskHost(subdomain)
        if (typeof host !== 'string') return { data: null, error: host.error }
        const ticketId = Number(input.ticket_id || input.id)
        if (!Number.isSafeInteger(ticketId) || ticketId < 1) return { data: null, error: 'ticket_id must be a positive integer' }
        try {
          const response = await fetchWithoutRedirects(`${host}/api/v2/tickets/${ticketId}/conversations`, {
            method: 'GET',
            headers: freshdeskHeaders(freshdeskAuth(token)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: freshdeskError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          const arr = Array.isArray(data) ? data : (data as Record<string, unknown>).conversations || []
          return { data: { conversations: arr } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Freshdesk request failed' }
        }
      },
    },
    add_note: {
      name: 'Add Note',
      description: 'Add a private (or public) note to a Freshdesk ticket. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = freshdeskToken(ctx)
        if (!token) return { data: null, error: 'A Freshdesk API key is required' }
        const subdomain = freshdeskSubdomain(ctx, input)
        const host = freshdeskHost(subdomain)
        if (typeof host !== 'string') return { data: null, error: host.error }
        const ticketId = Number(input.ticket_id || input.id)
        if (!Number.isSafeInteger(ticketId) || ticketId < 1) return { data: null, error: 'ticket_id must be a positive integer' }
        const body = String(input.body || '')
        if (!body) return { data: null, error: 'body (note text) is required' }
        const payload: Record<string, unknown> = { body }
        if (input.private !== undefined) payload.private = Boolean(input.private)
        if (input.incoming) payload.incoming = Boolean(input.incoming)
        if (input.user_id) payload.user_id = Number(input.user_id)
        if (Array.isArray(input.attachments)) payload.attachments = input.attachments
        try {
          const response = await fetchWithoutRedirects(`${host}/api/v2/tickets/${ticketId}/notes`, {
            method: 'POST',
            headers: freshdeskHeaders(freshdeskAuth(token), true),
            body: JSON.stringify(payload),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: freshdeskError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { note: data } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Freshdesk request failed' }
        }
      },
    },
    list_agents: {
      name: 'List Agents',
      description: 'List Freshdesk agents (optionally filtered by active state)',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = freshdeskToken(ctx)
        if (!token) return { data: null, error: 'A Freshdesk API key is required' }
        const subdomain = freshdeskSubdomain(ctx, input)
        const host = freshdeskHost(subdomain)
        if (typeof host !== 'string') return { data: null, error: host.error }
        const params = new URLSearchParams()
        if (input.email) params.set('email', String(input.email))
        if (input.page) params.set('page', String(input.page))
        try {
          const response = await fetchWithoutRedirects(`${host}/api/v2/agents?${params.toString()}`, {
            method: 'GET',
            headers: freshdeskHeaders(freshdeskAuth(token)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: freshdeskError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          const arr = Array.isArray(data) ? data : (data as Record<string, unknown>).agents || []
          const agents = Array.isArray(arr) && input.active !== undefined
            ? arr.filter((agent) => agent && typeof agent === 'object' && Boolean((agent as Record<string, unknown>).active) === Boolean(input.active))
            : arr
          return { data: { agents } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Freshdesk request failed' }
        }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const token = freshdeskToken(ctx)
    if (!token) return false
    const subdomain = freshdeskSubdomain(ctx, {})
    const host = freshdeskHost(subdomain)
    if (typeof host !== 'string') {
      // The subdomain is not in the credential yet — at least verify a key exists.
      return false
    }
    try {
      const response = await fetchWithoutRedirects(`${host}/api/v2/tickets?per_page=1`, {
        headers: freshdeskHeaders(freshdeskAuth(token)),
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) {
      recordProbeFailure('freshdesk_tickets', probeError)
      return false
    }
  },
}

export default freshdeskTicketsConnector
