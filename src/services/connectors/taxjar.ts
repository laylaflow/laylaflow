import { fetchWithoutRedirects } from './http-client'
import { recordProbeFailure } from './probe-diagnostics'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'

/**
 * TaxJar sales tax connector. Uses an API token. API: https://developers.taxjar.com/
 */
const BASE = 'https://api.taxjar.com/v2'

function taxjar_token(ctx: ConnectorContext): string {
  return String(ctx.auth.accessToken || ctx.auth.apiKey || '')
}

function taxjar_headers(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (token) headers.Authorization = `Bearer ${token}`
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function taxjar_error(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  return `TaxJar API error ${status}`
}

const taxjarConnector: ConnectorDefinition = {
  key: 'taxjar',
  name: 'TaxJar',
  operations: {
    list_orders: {
      name: 'List Orders',
      description: 'List orders in TaxJar',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = `${BASE}/transactions/orders`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: taxjar_headers(taxjar_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: taxjar_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'TaxJar request failed' }
        }
      },
    },
    get_order: {
      name: 'Get Order',
      description: 'Get an order by id',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = `${BASE}/transactions/orders/${String(input.transaction_id)}`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: taxjar_headers(taxjar_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: taxjar_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'TaxJar request failed' }
        }
      },
    },
    calculate_tax: {
      name: 'Calculate Tax',
      description: 'Calculate sales tax for an order',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = `${BASE}/taxes`
        try {
          const body = JSON.stringify(input.body || input)
          const response = await fetchWithoutRedirects(url, {
            method: 'POST',
            headers: taxjar_headers(taxjar_token(ctx), true),
            body,
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: taxjar_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'TaxJar request failed' }
        }
      },
    },
  },

  // Reuses the module's own read-only `list_orders` call, so endpoint and auth stay in one place.
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    try {
      const result = await taxjarConnector.operations.list_orders.execute(ctx, {})
      if (result.error) { recordProbeFailure('taxjar', result.error); return false }
      return true
    } catch (probeError) { recordProbeFailure('taxjar', probeError); return false }
  },
}

export default taxjarConnector
