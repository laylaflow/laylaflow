import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'

/**
 * WooCommerce extra operations. Uses consumer key + secret. Base URL is the user store URL.
 */
const BASE = '' // User-provided base URL

function woocommerce_extra_token(ctx: ConnectorContext): string {
  return String(ctx.auth.username || '')
}

function woocommerce_extra_headers(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function woocommerce_extra_error(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  return `WooCommerce Extra API error ${status}`
}

const woocommerce_extraConnector: ConnectorDefinition = {
  key: 'woocommerce_extra',
  name: 'WooCommerce Extra',
  operations: {
    list_customers: {
      name: 'List Customers',
      description: 'List customers in WooCommerce',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const baseUrl = String((ctx.auth as Record<string, unknown>).baseUrl || input.baseUrl || '')
        if (!baseUrl) return { data: null, error: 'WooCommerce Extra base URL is required' }
        const url = `${baseUrl}/wp-json/wc/v3/customers`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: woocommerce_extra_headers(woocommerce_extra_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: woocommerce_extra_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'WooCommerce Extra request failed' }
        }
      },
    },
    get_customer: {
      name: 'Get Customer',
      description: 'Get a customer by id',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const baseUrl = String((ctx.auth as Record<string, unknown>).baseUrl || input.baseUrl || '')
        if (!baseUrl) return { data: null, error: 'WooCommerce Extra base URL is required' }
        const url = `${baseUrl}/wp-json/wc/v3/customers/${String(input.customer_id)}`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: woocommerce_extra_headers(woocommerce_extra_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: woocommerce_extra_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'WooCommerce Extra request failed' }
        }
      },
    },
    list_products: {
      name: 'List Products',
      description: 'List products in WooCommerce',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const baseUrl = String((ctx.auth as Record<string, unknown>).baseUrl || input.baseUrl || '')
        if (!baseUrl) return { data: null, error: 'WooCommerce Extra base URL is required' }
        const url = `${baseUrl}/wp-json/wc/v3/products`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: woocommerce_extra_headers(woocommerce_extra_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: woocommerce_extra_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'WooCommerce Extra request failed' }
        }
      },
    },
  },
}

export default woocommerce_extraConnector
