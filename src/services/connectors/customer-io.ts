import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * Customer.io connector — uses HTTP Basic auth with the Site ID as the
 * username and the Track API key as the password.
 * API: https://customer.io/docs/api/
 */
const CUSTOMERIO_BASE = 'https://api.customer.io'

function customerioBasicAuth(ctx: ConnectorContext): string {
  const siteId = String(ctx.auth.username || ctx.auth.siteId || ctx.auth.site_id || '')
  const apiKey = String(ctx.auth.apiKey || ctx.auth.password || '')
  if (!siteId || !apiKey) return ''
  return 'Basic ' + Buffer.from(`${siteId}:${apiKey}`).toString('base64')
}

function customerioHeaders(auth: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Authorization: auth, Accept: 'application/json' }
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function customerioError(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  if (obj?.errors && typeof obj.errors === 'object') {
    const first = Object.values(obj.errors as Record<string, unknown>)[0]
    if (typeof first === 'string' && first) return first
  }
  return `Customer.io API error ${status}`
}

const customerioConnector: ConnectorDefinition = {
  key: 'customer_io',
  name: 'Customer.io',
  operations: {
    identify_customer: {
      name: 'Identify Customer',
      description: 'Create or update a customer in Customer.io. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const auth = customerioBasicAuth(ctx)
        if (!auth) return { data: null, error: 'Customer.io Site ID and API key are required' }
        const customerId = String(input.customer_id || input.email_or_id || '')
        if (!customerId) return { data: null, error: 'customer_id (or email_or_id) is required' }
        const body: Record<string, unknown> = {}
        if (input.email) body.email = String(input.email)
        if (input.first_name) body.first_name = String(input.first_name)
        if (input.last_name) body.last_name = String(input.last_name)
        if (input.name) body.name = String(input.name)
        if (input.created_at) body.created_at = input.created_at
        if (input.custom && typeof input.custom === 'object') {
          for (const [k, v] of Object.entries(input.custom as Record<string, unknown>)) body[k] = v
        }
        try {
          const response = await fetchWithoutRedirects(`${CUSTOMERIO_BASE}/api/v1/customers/${encodeURIComponent(customerId)}`, {
            method: 'POST',
            headers: customerioHeaders(auth, true),
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: customerioError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { customer_id: customerId, response: data || {} } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Customer.io request failed' } }
      },
    },
    track_event: {
      name: 'Track Event',
      description: 'Track a custom event for a customer in Customer.io. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const auth = customerioBasicAuth(ctx)
        if (!auth) return { data: null, error: 'Customer.io Site ID and API key are required' }
        const name = String(input.name || input.event_name || '')
        if (!name) return { data: null, error: 'name (event name) is required' }
        const customerId = String(input.customer_id || '')
        if (!customerId) return { data: null, error: 'customer_id is required' }
        const body: Record<string, unknown> = { name, customer_id: customerId }
        if (input.type) body.type = String(input.type)
        if (input.data && typeof input.data === 'object') {
          for (const [k, v] of Object.entries(input.data as Record<string, unknown>)) body[k] = v
        }
        if (input.timestamp) body.timestamp = input.timestamp
        try {
          const response = await fetchWithoutRedirects(`${CUSTOMERIO_BASE}/api/v1/events`, {
            method: 'POST',
            headers: customerioHeaders(auth, true),
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: customerioError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { event: name, customer_id: customerId, response: data || {} } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Customer.io request failed' } }
      },
    },
    delete_customer: {
      name: 'Delete Customer',
      description: 'Delete a customer from Customer.io. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const auth = customerioBasicAuth(ctx)
        if (!auth) return { data: null, error: 'Customer.io Site ID and API key are required' }
        const customerId = String(input.customer_id || input.email_or_id || '')
        if (!customerId) return { data: null, error: 'customer_id (or email_or_id) is required' }
        try {
          const response = await fetchWithoutRedirects(`${CUSTOMERIO_BASE}/api/v1/customers/${encodeURIComponent(customerId)}`, {
            method: 'DELETE',
            headers: customerioHeaders(auth),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          if (!response.ok) {
            const data = await readBoundedJson(response).catch(() => ({}))
            return { data: null, error: customerioError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { deleted: true, customer_id: customerId } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Customer.io request failed' } }
      },
    },
    add_to_segment: {
      name: 'Add to Segment',
      description: 'Add customers to a Customer.io segment. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const auth = customerioBasicAuth(ctx)
        if (!auth) return { data: null, error: 'Customer.io Site ID and API key are required' }
        const segmentId = String(input.segment_id || '')
        if (!segmentId) return { data: null, error: 'segment_id is required' }
        const ids = input.customer_ids
        if (!Array.isArray(ids) || ids.length === 0) return { data: null, error: 'customer_ids (array) is required' }
        const body = { ids: ids.map(String) }
        try {
          const response = await fetchWithoutRedirects(`${CUSTOMERIO_BASE}/api/v1/segments/${encodeURIComponent(segmentId)}/add_customers`, {
            method: 'POST',
            headers: customerioHeaders(auth, true),
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: customerioError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { segment_id: segmentId, added: ids.length, response: data || {} } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Customer.io request failed' } }
      },
    },
    remove_from_segment: {
      name: 'Remove from Segment',
      description: 'Remove customers from a Customer.io segment. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const auth = customerioBasicAuth(ctx)
        if (!auth) return { data: null, error: 'Customer.io Site ID and API key are required' }
        const segmentId = String(input.segment_id || '')
        if (!segmentId) return { data: null, error: 'segment_id is required' }
        const ids = input.customer_ids
        if (!Array.isArray(ids) || ids.length === 0) return { data: null, error: 'customer_ids (array) is required' }
        const body = { ids: ids.map(String) }
        try {
          const response = await fetchWithoutRedirects(`${CUSTOMERIO_BASE}/api/v1/segments/${encodeURIComponent(segmentId)}/remove_customers`, {
            method: 'POST',
            headers: customerioHeaders(auth, true),
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: customerioError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { segment_id: segmentId, removed: ids.length, response: data || {} } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Customer.io request failed' } }
      },
    },
    list_segments: {
      name: 'List Segments',
      description: 'List segments in Customer.io',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const auth = customerioBasicAuth(ctx)
        if (!auth) return { data: null, error: 'Customer.io Site ID and API key are required' }
        const limit = clampPageSize(Number(input.limit || 100), { fallback: 100, max: 1000 })
        const params = new URLSearchParams({ limit: String(limit) })
        if (input.start) params.set('start', String(input.start))
        try {
          const response = await fetchWithoutRedirects(`${CUSTOMERIO_BASE}/api/v1/segments?${params.toString()}`, {
            method: 'GET',
            headers: customerioHeaders(auth),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: customerioError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { segments: (data as Record<string, unknown>).segments || (data as Record<string, unknown>).results || [], next: (data as Record<string, unknown>).next } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Customer.io request failed' } }
      },
    },
    list_campaigns: {
      name: 'List Campaigns',
      description: 'List campaigns in Customer.io',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const auth = customerioBasicAuth(ctx)
        if (!auth) return { data: null, error: 'Customer.io Site ID and API key are required' }
        const limit = clampPageSize(Number(input.limit || 100), { fallback: 100, max: 1000 })
        const params = new URLSearchParams({ limit: String(limit) })
        if (input.start) params.set('start', String(input.start))
        try {
          const response = await fetchWithoutRedirects(`${CUSTOMERIO_BASE}/api/v1/campaigns?${params.toString()}`, {
            method: 'GET',
            headers: customerioHeaders(auth),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: customerioError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { campaigns: (data as Record<string, unknown>).campaigns || (data as Record<string, unknown>).results || [], next: (data as Record<string, unknown>).next } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Customer.io request failed' } }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const auth = customerioBasicAuth(ctx)
    if (!auth) return false
    try {
      const response = await fetchWithoutRedirects(`${CUSTOMERIO_BASE}/api/v1/segments?limit=1`, {
        headers: customerioHeaders(auth),
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) { recordProbeFailure('customer_io', probeError); return false }
  },
}

export default customerioConnector
