import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * Front connector — shared inbox. The API key is sent in the Authorization
 * Bearer header.
 * API: https://dev.frontapp.com/reference
 */
const FRONT_BASE = 'https://api2.frontapp.com'

const FRONT_CONTACT_HANDLE_SOURCES = new Set(['email', 'phone', 'twitter', 'facebook', 'intercom', 'front_chat', 'custom'])

function isFrontRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function validFrontHandles(value: unknown): value is Array<{ handle: string; source: string }> {
  return Array.isArray(value) && value.length > 0 && value.every((item) =>
    isFrontRecord(item)
    && typeof item.handle === 'string' && item.handle.trim().length > 0
    && typeof item.source === 'string' && FRONT_CONTACT_HANDLE_SOURCES.has(item.source),
  )
}

function frontToken(ctx: ConnectorContext): string {
  return String(ctx.auth.apiKey || ctx.auth.accessToken || '')
}

function frontHeaders(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Authorization: `Bearer ${token}`, Accept: 'application/json' }
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function frontError(data: unknown, status: number): string {
  const root = data as Record<string, unknown> | null
  const errors = root?._errors
  if (Array.isArray(errors) && errors.length > 0 && typeof errors[0] === 'object') {
    const first = (errors[0] as Record<string, unknown>).message
    if (typeof first === 'string' && first) return first
  }
  const message = root?.message
  if (typeof message === 'string' && message) return message
  return `Front API error ${status}`
}

const frontConnector: ConnectorDefinition = {
  key: 'front',
  name: 'Front',
  operations: {
    list_conversations: {
      name: 'List Conversations',
      description: 'List conversations in the shared inbox',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = frontToken(ctx)
        if (!token) return { data: null, error: 'Front API key is required' }
        const limit = clampPageSize(Number(input.limit || 25), { fallback: 25, max: 100 })
        const params = new URLSearchParams({ limit: String(limit) })
        if (input.page_token) params.set('page_token', String(input.page_token))
        if (input.q) params.set('q', String(input.q))
        if (input.inbox_id) params.set('inbox_id', String(input.inbox_id))
        try {
          const response = await fetchWithoutRedirects(`${FRONT_BASE}/api/v1/conversations?${params.toString()}`, {
            method: 'GET',
            headers: frontHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: frontError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          const root = data as Record<string, unknown>
          return { data: { conversations: root._results || root.conversations || [], meta: root._pagination || root.meta || {} } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Front request failed' }
        }
      },
    },
    get_conversation: {
      name: 'Get Conversation',
      description: 'Get a single Front conversation by id',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = frontToken(ctx)
        if (!token) return { data: null, error: 'Front API key is required' }
        const conversationId = String(input.conversation_id || input.id || '')
        if (!conversationId) return { data: null, error: 'conversation_id is required' }
        try {
          const response = await fetchWithoutRedirects(`${FRONT_BASE}/api/v1/conversations/${encodeURIComponent(conversationId)}`, {
            method: 'GET',
            headers: frontHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: frontError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { conversation: data } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Front request failed' }
        }
      },
    },
    list_contacts: {
      name: 'List Contacts',
      description: 'List Front contacts',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = frontToken(ctx)
        if (!token) return { data: null, error: 'Front API key is required' }
        const limit = clampPageSize(Number(input.limit || 25), { fallback: 25, max: 100 })
        const params = new URLSearchParams({ limit: String(limit) })
        if (input.page_token) params.set('page_token', String(input.page_token))
        try {
          const response = await fetchWithoutRedirects(`${FRONT_BASE}/api/v1/contacts?${params.toString()}`, {
            method: 'GET',
            headers: frontHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: frontError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          const root = data as Record<string, unknown>
          return { data: { contacts: root._results || root.contacts || [], meta: root._pagination || root.meta || {} } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Front request failed' }
        }
      },
    },
    create_contact: {
      name: 'Create Contact',
      description: 'Create a Front contact. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = frontToken(ctx)
        if (!token) return { data: null, error: 'Front API key is required' }
        const handles = input.handles
        if (!validFrontHandles(handles)) return { data: null, error: 'handles must be a non-empty array of {handle, source} using a supported Front source' }
        const body: Record<string, unknown> = { handles }
        if (input.name) body.name = String(input.name)
        if (input.description) body.description = String(input.description)
        if (input.custom_fields !== undefined) {
          if (!isFrontRecord(input.custom_fields)) return { data: null, error: 'custom_fields must be a JSON object' }
          body.custom_fields = input.custom_fields
        }
        try {
          const response = await fetchWithoutRedirects(`${FRONT_BASE}/api/v1/contacts`, {
            method: 'POST',
            headers: frontHeaders(token, true),
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: frontError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { contact: data } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Front request failed' }
        }
      },
    },
    update_contact: {
      name: 'Update Contact',
      description: 'Update a Front contact by id. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = frontToken(ctx)
        if (!token) return { data: null, error: 'Front API key is required' }
        const contactId = String(input.contact_id || input.id || '')
        if (!contactId) return { data: null, error: 'contact_id is required' }
        const body: Record<string, unknown> = {}
        if (input.name) body.name = String(input.name)
        if (input.description) body.description = String(input.description)
        if (input.handles !== undefined) return { data: null, error: 'Front does not update handles through PATCH contacts; use the Add Contact Handle endpoint instead' }
        if (input.custom_fields !== undefined) {
          if (!isFrontRecord(input.custom_fields)) return { data: null, error: 'custom_fields must be a JSON object' }
          body.custom_fields = input.custom_fields
        }
        if (Object.keys(body).length === 0) return { data: null, error: 'at least one updatable field is required (name, description, custom_fields)' }
        try {
          const response = await fetchWithoutRedirects(`${FRONT_BASE}/api/v1/contacts/${encodeURIComponent(contactId)}`, {
            method: 'PATCH',
            headers: frontHeaders(token, true),
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: frontError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { contact: data } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Front request failed' }
        }
      },
    },
    add_contact_handle: {
      name: 'Add Contact Handle',
      description: 'Add an email, phone, or social handle to an existing Front contact. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = frontToken(ctx)
        if (!token) return { data: null, error: 'Front API key is required' }
        const contactId = String(input.contact_id || input.id || '').trim()
        if (!contactId) return { data: null, error: 'contact_id is required' }
        const handle = String(input.handle || '').trim()
        const source = String(input.source || '').trim()
        if (!handle) return { data: null, error: 'handle is required' }
        if (!FRONT_CONTACT_HANDLE_SOURCES.has(source)) return { data: null, error: 'source must be email, phone, twitter, facebook, intercom, front_chat, or custom' }
        try {
          const response = await fetchWithoutRedirects(`${FRONT_BASE}/api/v1/contacts/${encodeURIComponent(contactId)}/handles`, {
            method: 'POST',
            headers: frontHeaders(token, true),
            body: JSON.stringify({ handle, source }),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: frontError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { contact_id: contactId, handle, source, added: true, result: data } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Front request failed' }
        }
      },
    },
    list_inboxes: {
      name: 'List Inboxes',
      description: 'List Front inboxes',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = frontToken(ctx)
        if (!token) return { data: null, error: 'Front API key is required' }
        const limit = clampPageSize(Number(input.limit || 25), { fallback: 25, max: 100 })
        const params = new URLSearchParams({ limit: String(limit) })
        if (input.page_token) params.set('page_token', String(input.page_token))
        try {
          const response = await fetchWithoutRedirects(`${FRONT_BASE}/api/v1/inboxes?${params.toString()}`, {
            method: 'GET',
            headers: frontHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: frontError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          const root = data as Record<string, unknown>
          return { data: { inboxes: root._results || root.inboxes || [], meta: root._pagination || root.meta || {} } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Front request failed' }
        }
      },
    },
    send_message: {
      name: 'Send Message',
      description: 'Send a message into a Front conversation. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = frontToken(ctx)
        if (!token) return { data: null, error: 'Front API key is required' }
        const conversationId = String(input.conversation_id || input.id || '')
        if (!conversationId) return { data: null, error: 'conversation_id is required' }
        const body = String(input.body || '')
        if (!body) return { data: null, error: 'body (message text) is required' }
        const payload: Record<string, unknown> = { body }
        if (input.author_id) payload.author_id = String(input.author_id)
        if (input.subject) payload.subject = String(input.subject)
        if (input.channel_id) payload.channel_id = String(input.channel_id)
        if (input.to && Array.isArray(input.to)) payload.to = input.to
        if (input.cc && Array.isArray(input.cc)) payload.cc = input.cc
        if (input.bcc && Array.isArray(input.bcc)) payload.bcc = input.bcc
        if (input.attachments && Array.isArray(input.attachments)) payload.attachments = input.attachments
        if (input.signature) payload.signature = Boolean(input.signature)
        try {
          const response = await fetchWithoutRedirects(`${FRONT_BASE}/api/v1/conversations/${encodeURIComponent(conversationId)}/messages`, {
            method: 'POST',
            headers: frontHeaders(token, true),
            body: JSON.stringify(payload),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: frontError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { message: data } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Front request failed' }
        }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const token = frontToken(ctx)
    if (!token) return false
    try {
      const response = await fetchWithoutRedirects(`${FRONT_BASE}/api/v1/me`, {
        headers: frontHeaders(token),
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) {
      recordProbeFailure('front', probeError)
      return false
    }
  },
}

export default frontConnector
