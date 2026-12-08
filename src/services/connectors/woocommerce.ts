import { fetchToPublicHost } from './http-client'
import { publicHttpsBaseUrl } from './host-safety'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * WooCommerce connector — uses the REST API on the customer's store.
 * Auth: consumer_key + consumer_secret (HTTP Basic). Store URL is provided
 * on the credential as `shop` or `site` and used to build the endpoint.
 * API: https://woocommerce.github.io/woocommerce-rest-api-docs/
 *
 * The store is a host the customer chose, so it is https-only and must be a public host
 * (publicHttpsBaseUrl), and every request goes through the DNS-pinned fetchToPublicHost.
 * An invalid URL is treated as a missing one.
 */
function woocommerceBase(ctx: ConnectorContext): string {
  const store = publicHttpsBaseUrl((ctx.auth as Record<string, unknown>).shop || (ctx.auth as Record<string, unknown>).site || '')
  return store ? `${store}/wp-json/wc/v3` : ''
}

const woocommerceConnector: ConnectorDefinition = {
  key: 'woocommerce',
  name: 'WooCommerce',
  operations: {
    list_orders: {
      name: 'List Orders',
      description: 'List WooCommerce orders',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const base = woocommerceBase(ctx)
        if (!base) return { data: null, error: 'WooCommerce store URL is required (set as "shop" field)' }
        const key = String(ctx.auth.apiKey || (ctx.auth as Record<string, unknown>).consumer_key || '')
        const secret = String(ctx.auth.password || (ctx.auth as Record<string, unknown>).consumer_secret || '')
        if (!key || !secret) return { data: null, error: 'WooCommerce consumer_key and consumer_secret are required' }
        const perPage = clampPageSize(Number(input.per_page || 20), { fallback: 20, max: 100 })
        try {
          const response = await fetchToPublicHost(`${base}/orders?per_page=${perPage}`, {
            method: 'GET',
            headers: { Authorization: 'Basic ' + Buffer.from(`${key}:${secret}`).toString('base64'), Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const errMsg = typeof (data as Record<string, unknown>)?.message === 'string' ? String((data as Record<string, unknown>).message) : `WooCommerce API error ${response.status}`
            return { data, error: errMsg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { orders: Array.isArray(data) ? data : [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'WooCommerce request failed' } }
      },
    },
    get_order: {
      name: 'Get Order',
      description: 'Get a WooCommerce order by ID',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const base = woocommerceBase(ctx)
        if (!base) return { data: null, error: 'WooCommerce store URL is required' }
        const key = String(ctx.auth.apiKey || (ctx.auth as Record<string, unknown>).consumer_key || '')
        const secret = String(ctx.auth.password || (ctx.auth as Record<string, unknown>).consumer_secret || '')
        if (!key || !secret) return { data: null, error: 'WooCommerce consumer_key and consumer_secret are required' }
        const orderId = String(input.order_id || '')
        if (!orderId) return { data: null, error: 'order_id is required' }
        try {
          const response = await fetchToPublicHost(`${base}/orders/${encodeURIComponent(orderId)}`, {
            method: 'GET',
            headers: { Authorization: 'Basic ' + Buffer.from(`${key}:${secret}`).toString('base64'), Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: `WooCommerce API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { order: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'WooCommerce request failed' } }
      },
    },
    update_order: {
      name: 'Update Order',
      description: 'Update a WooCommerce order (e.g. status). Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const base = woocommerceBase(ctx)
        if (!base) return { data: null, error: 'WooCommerce store URL is required' }
        const key = String(ctx.auth.apiKey || (ctx.auth as Record<string, unknown>).consumer_key || '')
        const secret = String(ctx.auth.password || (ctx.auth as Record<string, unknown>).consumer_secret || '')
        if (!key || !secret) return { data: null, error: 'WooCommerce consumer_key and consumer_secret are required' }
        const orderId = String(input.order_id || '')
        if (!orderId) return { data: null, error: 'order_id is required' }
        const body: Record<string, unknown> = {}
        if (input.status) body.status = String(input.status)
        if (input.note) body.customer_note = String(input.note)
        try {
          const response = await fetchToPublicHost(`${base}/orders/${encodeURIComponent(orderId)}`, {
            method: 'PUT',
            headers: { Authorization: 'Basic ' + Buffer.from(`${key}:${secret}`).toString('base64'), 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: `WooCommerce API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { order: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'WooCommerce request failed' } }
      },
    },
    list_products: {
      name: 'List Products',
      description: 'List WooCommerce products',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const base = woocommerceBase(ctx)
        if (!base) return { data: null, error: 'WooCommerce store URL is required' }
        const key = String(ctx.auth.apiKey || (ctx.auth as Record<string, unknown>).consumer_key || '')
        const secret = String(ctx.auth.password || (ctx.auth as Record<string, unknown>).consumer_secret || '')
        if (!key || !secret) return { data: null, error: 'WooCommerce consumer_key and consumer_secret are required' }
        const perPage = clampPageSize(Number(input.per_page || 20), { fallback: 20, max: 100 })
        try {
          const response = await fetchToPublicHost(`${base}/products?per_page=${perPage}`, {
            method: 'GET',
            headers: { Authorization: 'Basic ' + Buffer.from(`${key}:${secret}`).toString('base64'), Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: `WooCommerce API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { products: Array.isArray(data) ? data : [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'WooCommerce request failed' } }
      },
    },
    list_customers: {
      name: 'List Customers',
      description: 'List WooCommerce customers',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const base = woocommerceBase(ctx)
        if (!base) return { data: null, error: 'WooCommerce store URL is required' }
        const key = String(ctx.auth.apiKey || (ctx.auth as Record<string, unknown>).consumer_key || '')
        const secret = String(ctx.auth.password || (ctx.auth as Record<string, unknown>).consumer_secret || '')
        if (!key || !secret) return { data: null, error: 'WooCommerce consumer_key and consumer_secret are required' }
        const perPage = clampPageSize(Number(input.per_page || 20), { fallback: 20, max: 100 })
        try {
          const response = await fetchToPublicHost(`${base}/customers?per_page=${perPage}`, {
            method: 'GET',
            headers: { Authorization: 'Basic ' + Buffer.from(`${key}:${secret}`).toString('base64'), Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: `WooCommerce API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { customers: Array.isArray(data) ? data : [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'WooCommerce request failed' } }
      },
    },
    create_product: {
      name: 'Create Product',
      description: 'Create a WooCommerce product. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const base = woocommerceBase(ctx)
        if (!base) return { data: null, error: 'WooCommerce store URL is required' }
        const key = String(ctx.auth.apiKey || (ctx.auth as Record<string, unknown>).consumer_key || '')
        const secret = String(ctx.auth.password || (ctx.auth as Record<string, unknown>).consumer_secret || '')
        if (!key || !secret) return { data: null, error: 'WooCommerce consumer_key and consumer_secret are required' }
        const name = String(input.name || '')
        if (!name) return { data: null, error: 'name is required' }
        const body: Record<string, unknown> = { name, type: String(input.type || 'simple'), regular_price: String(input.regular_price || '0') }
        if (input.description) body.description = String(input.description)
        try {
          const response = await fetchToPublicHost(`${base}/products`, {
            method: 'POST',
            headers: { Authorization: 'Basic ' + Buffer.from(`${key}:${secret}`).toString('base64'), 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: `WooCommerce API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { product: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'WooCommerce request failed' } }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const base = woocommerceBase(ctx)
    if (!base) return false
    const key = String(ctx.auth.apiKey || (ctx.auth as Record<string, unknown>).consumer_key || '')
    const secret = String(ctx.auth.password || (ctx.auth as Record<string, unknown>).consumer_secret || '')
    if (!key || !secret) return false
    try {
      const response = await fetchToPublicHost(`${base}/system_status`, {
        headers: { Authorization: 'Basic ' + Buffer.from(`${key}:${secret}`).toString('base64'), Accept: 'application/json' },
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) { recordProbeFailure('woocommerce', probeError); return false }
  },
}

export default woocommerceConnector
