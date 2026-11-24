import { fetchWithoutRedirects } from './http-client'
import { recordProbeFailure } from './probe-diagnostics'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'

/**
 * Squarespace commerce connector. Uses an API key. API: https://developers.squarespace.com/
 */
const BASE = 'https://api.squarespace.com/1.0'

function squarespace_token(ctx: ConnectorContext): string {
  return String(ctx.auth.accessToken || ctx.auth.apiKey || '')
}

function squarespace_headers(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (token) headers.Authorization = `Bearer ${token}`
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function squarespace_error(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  return `Squarespace API error ${status}`
}

const squarespaceConnector: ConnectorDefinition = {
  key: 'squarespace',
  name: 'Squarespace',
  operations: {
    list_orders: {
      name: 'List Orders',
      description: 'List orders in Squarespace',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = squarespace_token(ctx)
        if (!token) return { data: null, error: 'Squarespace API key is required' }
        const url = `${BASE}/commerce/orders`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: squarespace_headers(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: squarespace_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Squarespace request failed' }
        }
      },
    },
    get_order: {
      name: 'Get Order',
      description: 'Get an order by id',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = squarespace_token(ctx)
        if (!token) return { data: null, error: 'Squarespace API key is required' }
        const url = `${BASE}/commerce/orders/${String(input.order_id)}`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: squarespace_headers(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: squarespace_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Squarespace request failed' }
        }
      },
    },
    list_products: {
      name: 'List Products',
      description: 'List products in Squarespace',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = squarespace_token(ctx)
        if (!token) return { data: null, error: 'Squarespace API key is required' }
        const url = `${BASE}/commerce/products`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: squarespace_headers(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: squarespace_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Squarespace request failed' }
        }
      },
    },
  },

  // Reuses the module's own read-only `list_products` call, so endpoint and auth stay in one place.
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    try {
      const result = await squarespaceConnector.operations.list_products.execute(ctx, {})
      if (result.error) { recordProbeFailure('squarespace', result.error); return false }
      return true
    } catch (probeError) { recordProbeFailure('squarespace', probeError); return false }
  },
}

export default squarespaceConnector
