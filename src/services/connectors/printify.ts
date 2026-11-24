import { fetchWithoutRedirects } from './http-client'
import { recordProbeFailure } from './probe-diagnostics'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'

/**
 * Printify print-on-demand connector. Uses a personal access token. API: https://developers.printify.com/
 */
const BASE = 'https://api.printify.com/v1'

function printify_token(ctx: ConnectorContext): string {
  return String(ctx.auth.accessToken || ctx.auth.apiKey || '')
}

function printify_headers(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (token) headers.Authorization = `Bearer ${token}`
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function printify_error(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  return `Printify API error ${status}`
}

const printifyConnector: ConnectorDefinition = {
  key: 'printify',
  name: 'Printify',
  operations: {
    list_shops: {
      name: 'List Shops',
      description: 'List connected shops',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = `${BASE}/shops.json`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: printify_headers(printify_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: printify_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Printify request failed' }
        }
      },
    },
    list_products: {
      name: 'List Products',
      description: 'List products for a shop',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = `${BASE}/shops/${String(input.shop_id)}/products.json`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: printify_headers(printify_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: printify_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Printify request failed' }
        }
      },
    },
    get_product: {
      name: 'Get Product',
      description: 'Get a product by id',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = `${BASE}/shops/${String(input.shop_id)}/products/${String(input.product_id)}.json`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: printify_headers(printify_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: printify_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Printify request failed' }
        }
      },
    },
  },

  // Reuses the module's own read-only `list_shops` call, so endpoint and auth stay in one place.
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    try {
      const result = await printifyConnector.operations.list_shops.execute(ctx, {})
      if (result.error) { recordProbeFailure('printify', result.error); return false }
      return true
    } catch (probeError) { recordProbeFailure('printify', probeError); return false }
  },
}

export default printifyConnector
