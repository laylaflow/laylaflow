import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'

/**
 * Magento connector — uses an integration access token. The base URL is the user Magento store URL.
 */
const BASE = '' // User-provided base URL

function magento_token(ctx: ConnectorContext): string {
  return String(ctx.auth.accessToken || ctx.auth.apiKey || '')
}

function magento_headers(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (token) headers.Authorization = `Bearer ${token}`
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function magento_error(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  return `Magento API error ${status}`
}

const magentoConnector: ConnectorDefinition = {
  key: 'magento',
  name: 'Magento',
  operations: {
    list_orders: {
      name: 'List Orders',
      description: 'List orders from the Magento store',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = magento_token(ctx)
        if (!token) return { data: null, error: 'Magento API key is required' }
        const baseUrl = String((ctx.auth as Record<string, unknown>).baseUrl || input.baseUrl || '')
        if (!baseUrl) return { data: null, error: 'Magento base URL is required' }
        const url = `${baseUrl}/rest/V1/orders`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: magento_headers(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: magento_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Magento request failed' }
        }
      },
    },
    get_order: {
      name: 'Get Order',
      description: 'Get details of a specific order',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = magento_token(ctx)
        if (!token) return { data: null, error: 'Magento API key is required' }
        const baseUrl = String((ctx.auth as Record<string, unknown>).baseUrl || input.baseUrl || '')
        if (!baseUrl) return { data: null, error: 'Magento base URL is required' }
        const url = `${baseUrl}/rest/V1/orders/${String(input.order_id)}`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: magento_headers(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: magento_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Magento request failed' }
        }
      },
    },
    create_product: {
      name: 'Create Product',
      description: 'Create a new product. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = magento_token(ctx)
        if (!token) return { data: null, error: 'Magento API key is required' }
        const baseUrl = String((ctx.auth as Record<string, unknown>).baseUrl || input.baseUrl || '')
        if (!baseUrl) return { data: null, error: 'Magento base URL is required' }
        const url = `${baseUrl}/rest/V1/products`
        try {
          const body = JSON.stringify(input)
          const response = await fetchWithoutRedirects(url, {
            method: 'POST',
            headers: magento_headers(token, true),
            body,
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: magento_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Magento request failed' }
        }
      },
    },
  },
}

export default magentoConnector
