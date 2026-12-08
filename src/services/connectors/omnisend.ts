import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * Omnisend connector — uses an API key in the `X-API-KEY` header.
 * API: https://api-docs.omnisend.com/
 */
const OMNISEND_BASE = 'https://api.omnisend.com'

function omnisendToken(ctx: ConnectorContext): string {
  return String(ctx.auth.apiKey || ctx.auth.accessToken || '')
}

function omnisendHeaders(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { 'X-API-KEY': token, Accept: 'application/json' }
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function omnisendError(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  return `Omnisend API error ${status}`
}

const omnisendConnector: ConnectorDefinition = {
  key: 'omnisend',
  name: 'Omnisend',
  operations: {
    list_contacts: {
      name: 'List Contacts',
      description: 'List Omnisend contacts',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = omnisendToken(ctx)
        if (!token) return { data: null, error: 'Omnisend API key is required' }
        const limit = clampPageSize(Number(input.limit || 100), { fallback: 100, max: 1000 })
        const params = new URLSearchParams({ limit: String(limit) })
        if (input.offset) params.set('offset', String(input.offset))
        if (input.status) params.set('status', String(input.status))
        try {
          const response = await fetchWithoutRedirects(`${OMNISEND_BASE}/v3/contacts?${params.toString()}`, {
            method: 'GET',
            headers: omnisendHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: omnisendError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { contacts: (data as Record<string, unknown>).contacts || [], pagination: (data as Record<string, unknown>).pagination || {} } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Omnisend request failed' } }
      },
    },
    get_contact: {
      name: 'Get Contact',
      description: 'Get an Omnisend contact by ID',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = omnisendToken(ctx)
        if (!token) return { data: null, error: 'Omnisend API key is required' }
        const contactId = String(input.contact_id || '')
        if (!contactId) return { data: null, error: 'contact_id is required' }
        try {
          const response = await fetchWithoutRedirects(`${OMNISEND_BASE}/v3/contacts/${encodeURIComponent(contactId)}`, {
            method: 'GET',
            headers: omnisendHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: omnisendError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { contact: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Omnisend request failed' } }
      },
    },
    create_contact: {
      name: 'Create Contact',
      description: 'Create a contact in Omnisend. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = omnisendToken(ctx)
        if (!token) return { data: null, error: 'Omnisend API key is required' }
        const identifiers = input.identifiers
        if (!Array.isArray(identifiers) || identifiers.length === 0) return { data: null, error: 'identifiers (array of {type, id, channels}) is required' }
        const body: Record<string, unknown> = { identifiers }
        if (input.first_name) body.firstName = String(input.first_name)
        if (input.last_name) body.lastName = String(input.last_name)
        if (input.tags && Array.isArray(input.tags)) body.tags = input.tags
        if (input.custom_properties && typeof input.custom_properties === 'object') body.customProperties = input.custom_properties
        if (input.send_welcome_email !== undefined) body.sendWelcomeEmail = Boolean(input.send_welcome_email)
        try {
          const response = await fetchWithoutRedirects(`${OMNISEND_BASE}/v3/contacts`, {
            method: 'POST',
            headers: omnisendHeaders(token, true),
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: omnisendError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { contact: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Omnisend request failed' } }
      },
    },
    list_carts: {
      name: 'List Carts',
      description: 'List Omnisend carts',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = omnisendToken(ctx)
        if (!token) return { data: null, error: 'Omnisend API key is required' }
        const limit = clampPageSize(Number(input.limit || 100), { fallback: 100, max: 1000 })
        const params = new URLSearchParams({ limit: String(limit) })
        if (input.offset) params.set('offset', String(input.offset))
        try {
          const response = await fetchWithoutRedirects(`${OMNISEND_BASE}/v3/carts?${params.toString()}`, {
            method: 'GET',
            headers: omnisendHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: omnisendError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { carts: (data as Record<string, unknown>).carts || [], pagination: (data as Record<string, unknown>).pagination || {} } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Omnisend request failed' } }
      },
    },
    list_orders: {
      name: 'List Orders',
      description: 'List Omnisend orders',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = omnisendToken(ctx)
        if (!token) return { data: null, error: 'Omnisend API key is required' }
        const limit = clampPageSize(Number(input.limit || 100), { fallback: 100, max: 1000 })
        const params = new URLSearchParams({ limit: String(limit) })
        if (input.offset) params.set('offset', String(input.offset))
        if (input.status) params.set('status', String(input.status))
        try {
          const response = await fetchWithoutRedirects(`${OMNISEND_BASE}/v3/orders?${params.toString()}`, {
            method: 'GET',
            headers: omnisendHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: omnisendError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { orders: (data as Record<string, unknown>).orders || [], pagination: (data as Record<string, unknown>).pagination || {} } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Omnisend request failed' } }
      },
    },
    create_order: {
      name: 'Create Order',
      description: 'Create an order in Omnisend. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = omnisendToken(ctx)
        if (!token) return { data: null, error: 'Omnisend API key is required' }
        const orderID = String(input.order_id || '')
        if (!orderID) return { data: null, error: 'order_id is required' }
        const body: Record<string, unknown> = { orderID }
        if (input.contact_id) body.contactID = String(input.contact_id)
        if (input.email) body.email = String(input.email)
        if (input.phone) body.phone = String(input.phone)
        if (input.currency) body.currency = String(input.currency)
        if (input.total_sum !== undefined) body.totalSum = Number(input.total_sum)
        if (input.sub_total_sum !== undefined) body.subTotalSum = Number(input.sub_total_sum)
        if (input.status) body.status = String(input.status)
        if (input.products && Array.isArray(input.products)) body.products = input.products
        if (input.created_at) body.createdAt = String(input.created_at)
        if (input.updated_at) body.updatedAt = String(input.updated_at)
        try {
          const response = await fetchWithoutRedirects(`${OMNISEND_BASE}/v3/orders`, {
            method: 'POST',
            headers: omnisendHeaders(token, true),
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: omnisendError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { order: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Omnisend request failed' } }
      },
    },
    list_products: {
      name: 'List Products',
      description: 'List Omnisend products',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = omnisendToken(ctx)
        if (!token) return { data: null, error: 'Omnisend API key is required' }
        const limit = clampPageSize(Number(input.limit || 100), { fallback: 100, max: 1000 })
        const params = new URLSearchParams({ limit: String(limit) })
        if (input.offset) params.set('offset', String(input.offset))
        try {
          const response = await fetchWithoutRedirects(`${OMNISEND_BASE}/v3/products?${params.toString()}`, {
            method: 'GET',
            headers: omnisendHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: omnisendError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { products: (data as Record<string, unknown>).products || [], pagination: (data as Record<string, unknown>).pagination || {} } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Omnisend request failed' } }
      },
    },
    trigger_event: {
      name: 'Trigger Event',
      description: 'Trigger a custom event in Omnisend. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = omnisendToken(ctx)
        if (!token) return { data: null, error: 'Omnisend API key is required' }
        const email = String(input.email || '')
        const phone = String(input.phone || '')
        if (!email && !phone) return { data: null, error: 'email or phone is required' }
        const eventName = String(input.event_name || '')
        if (!eventName) return { data: null, error: 'event_name is required' }
        const body: Record<string, unknown> = { eventName }
        if (email) body.email = email
        if (phone) body.phone = phone
        if (input.contact_id) body.contactID = String(input.contact_id)
        if (input.properties && typeof input.properties === 'object') body.properties = input.properties
        if (input.created_at) body.createdAt = String(input.created_at)
        try {
          const response = await fetchWithoutRedirects(`${OMNISEND_BASE}/v3/events`, {
            method: 'POST',
            headers: omnisendHeaders(token, true),
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: omnisendError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { event: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Omnisend request failed' } }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const token = omnisendToken(ctx)
    if (!token) return false
    try {
      const response = await fetchWithoutRedirects(`${OMNISEND_BASE}/v3/contacts?limit=1`, {
        headers: omnisendHeaders(token),
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) { recordProbeFailure('omnisend', probeError); return false }
  },
}

export default omnisendConnector
