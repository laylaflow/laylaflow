import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * Podium connector — customer messaging. The API key is sent in the
 * Authorization Bearer header.
 * API: https://docs.podium.com/reference
 */
const PODIUM_BASE = 'https://api.podium.com'

function podiumToken(ctx: ConnectorContext): string {
  return String(ctx.auth.apiKey || ctx.auth.accessToken || '')
}

function podiumHeaders(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Authorization: `Bearer ${token}`, Accept: 'application/json' }
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function podiumError(data: unknown, status: number): string {
  const root = data as Record<string, unknown> | null
  const message = root?.message
  if (typeof message === 'string' && message) return message
  const errors = root?.errors
  if (Array.isArray(errors) && errors.length > 0 && typeof errors[0] === 'object') {
    const first = (errors[0] as Record<string, unknown>).message
    if (typeof first === 'string' && first) return first
  }
  const detail = root?.detail
  if (typeof detail === 'string' && detail) return detail
  return `Podium API error ${status}`
}

const podiumConnector: ConnectorDefinition = {
  key: 'podium',
  name: 'Podium',
  operations: {
    list_contacts: {
      name: 'List Contacts',
      description: 'List Podium contacts',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = podiumToken(ctx)
        if (!token) return { data: null, error: 'Podium API key is required' }
        const limit = clampPageSize(Number(input.limit || 25), { fallback: 25, max: 100 })
        const params = new URLSearchParams({ limit: String(limit) })
        if (input.page) params.set('page', String(input.page))
        if (input.location_id) params.set('location_id', String(input.location_id))
        try {
          const response = await fetchWithoutRedirects(`${PODIUM_BASE}/v1/contacts?${params.toString()}`, {
            method: 'GET',
            headers: podiumHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: podiumError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          const root = data as Record<string, unknown>
          return { data: { contacts: root.contacts || root.data || [], meta: root.meta || root.pagination || {} } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Podium request failed' }
        }
      },
    },
    get_contact: {
      name: 'Get Contact',
      description: 'Get a single Podium contact by id',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = podiumToken(ctx)
        if (!token) return { data: null, error: 'Podium API key is required' }
        const contactId = String(input.contact_id || input.id || '')
        if (!contactId) return { data: null, error: 'contact_id is required' }
        try {
          const response = await fetchWithoutRedirects(`${PODIUM_BASE}/v1/contacts/${encodeURIComponent(contactId)}`, {
            method: 'GET',
            headers: podiumHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: podiumError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { contact: data } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Podium request failed' }
        }
      },
    },
    create_contact: {
      name: 'Create Contact',
      description: 'Create a Podium contact. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = podiumToken(ctx)
        if (!token) return { data: null, error: 'Podium API key is required' }
        const name = String(input.name || '')
        if (!name) return { data: null, error: 'name is required' }
        const phone = String(input.phone || '')
        if (!phone) return { data: null, error: 'phone is required (E.164 format)' }
        const body: Record<string, unknown> = { name, phone }
        if (input.email) body.email = String(input.email)
        if (input.location_id) body.locationId = String(input.location_id)
        if (input.customer_id) body.customerId = String(input.customer_id)
        if (input.custom_fields && typeof input.custom_fields === 'object') body.customFields = input.custom_fields
        try {
          const response = await fetchWithoutRedirects(`${PODIUM_BASE}/v1/contacts`, {
            method: 'POST',
            headers: podiumHeaders(token, true),
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: podiumError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { contact: data } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Podium request failed' }
        }
      },
    },
    list_messages: {
      name: 'List Messages',
      description: 'List Podium messages',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = podiumToken(ctx)
        if (!token) return { data: null, error: 'Podium API key is required' }
        const limit = clampPageSize(Number(input.limit || 25), { fallback: 25, max: 100 })
        const params = new URLSearchParams({ limit: String(limit) })
        if (input.page) params.set('page', String(input.page))
        if (input.contact_id) params.set('contact_id', String(input.contact_id))
        if (input.location_id) params.set('location_id', String(input.location_id))
        if (input.inbox_id) params.set('inbox_id', String(input.inbox_id))
        try {
          const response = await fetchWithoutRedirects(`${PODIUM_BASE}/v1/messages?${params.toString()}`, {
            method: 'GET',
            headers: podiumHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: podiumError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          const root = data as Record<string, unknown>
          return { data: { messages: root.messages || root.data || [], meta: root.meta || root.pagination || {} } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Podium request failed' }
        }
      },
    },
    send_message: {
      name: 'Send Message',
      description: 'Send a Podium message to a contact. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = podiumToken(ctx)
        if (!token) return { data: null, error: 'Podium API key is required' }
        const contactId = String(input.contact_id || '')
        if (!contactId) return { data: null, error: 'contact_id is required' }
        const message = String(input.message || input.body || '')
        if (!message) return { data: null, error: 'message (message text) is required' }
        const body: Record<string, unknown> = { contactId, message }
        if (input.location_id) body.locationId = String(input.location_id)
        if (input.inbox_id) body.inboxId = String(input.inbox_id)
        if (input.attachments && Array.isArray(input.attachments)) body.attachments = input.attachments
        try {
          const response = await fetchWithoutRedirects(`${PODIUM_BASE}/v1/messages`, {
            method: 'POST',
            headers: podiumHeaders(token, true),
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: podiumError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { message: data } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Podium request failed' }
        }
      },
    },
    list_reviews: {
      name: 'List Reviews',
      description: 'List Podium reviews',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = podiumToken(ctx)
        if (!token) return { data: null, error: 'Podium API key is required' }
        const limit = clampPageSize(Number(input.limit || 25), { fallback: 25, max: 100 })
        const params = new URLSearchParams({ limit: String(limit) })
        if (input.page) params.set('page', String(input.page))
        if (input.location_id) params.set('location_id', String(input.location_id))
        if (input.site) params.set('site', String(input.site))
        try {
          const response = await fetchWithoutRedirects(`${PODIUM_BASE}/v1/reviews?${params.toString()}`, {
            method: 'GET',
            headers: podiumHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: podiumError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          const root = data as Record<string, unknown>
          return { data: { reviews: root.reviews || root.data || [], meta: root.meta || root.pagination || {} } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Podium request failed' }
        }
      },
    },
    list_inboxes: {
      name: 'List Inboxes',
      description: 'List Podium inboxes',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = podiumToken(ctx)
        if (!token) return { data: null, error: 'Podium API key is required' }
        const limit = clampPageSize(Number(input.limit || 25), { fallback: 25, max: 100 })
        const params = new URLSearchParams({ limit: String(limit) })
        if (input.page) params.set('page', String(input.page))
        if (input.location_id) params.set('location_id', String(input.location_id))
        try {
          const response = await fetchWithoutRedirects(`${PODIUM_BASE}/v1/inboxes?${params.toString()}`, {
            method: 'GET',
            headers: podiumHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: podiumError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          const root = data as Record<string, unknown>
          return { data: { inboxes: root.inboxes || root.data || [], meta: root.meta || root.pagination || {} } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Podium request failed' }
        }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const token = podiumToken(ctx)
    if (!token) return false
    try {
      const response = await fetchWithoutRedirects(`${PODIUM_BASE}/v1/contacts?limit=1`, {
        headers: podiumHeaders(token),
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) {
      recordProbeFailure('podium', probeError)
      return false
    }
  },
}

export default podiumConnector
