import { fetchWithoutRedirects } from './http-client'
import { recordProbeFailure } from './probe-diagnostics'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'

/**
 * Printful print-on-demand connector. Uses a personal access token. API: https://developers.printful.com/
 */
const BASE = 'https://api.printful.com'

function printful_token(ctx: ConnectorContext): string {
  return String(ctx.auth.accessToken || ctx.auth.apiKey || '')
}

function printful_headers(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (token) headers.Authorization = `Bearer ${token}`
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function printful_error(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  return `Printful API error ${status}`
}

const printfulConnector: ConnectorDefinition = {
  key: 'printful',
  name: 'Printful',
  operations: {
    list_orders: {
      name: 'List Orders',
      description: 'List orders in Printful',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = `${BASE}/orders`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: printful_headers(printful_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: printful_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Printful request failed' }
        }
      },
    },
    get_order: {
      name: 'Get Order',
      description: 'Get an order by id',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = `${BASE}/orders/${String(input.order_id)}`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: printful_headers(printful_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: printful_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Printful request failed' }
        }
      },
    },
    list_products: {
      name: 'List Products',
      description: 'List catalog products',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = `${BASE}/products`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: printful_headers(printful_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: printful_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Printful request failed' }
        }
      },
    },
  },

  // Reuses the module's own read-only `list_orders` call, so endpoint and auth stay in one place.
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    try {
      const result = await printfulConnector.operations.list_orders.execute(ctx, {})
      if (result.error) { recordProbeFailure('printful', result.error); return false }
      return true
    } catch (probeError) { recordProbeFailure('printful', probeError); return false }
  },
}

export default printfulConnector
