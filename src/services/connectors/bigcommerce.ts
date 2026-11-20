import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * BigCommerce connector — uses an API Access Token (X-Auth-Token) plus the
 * app's Client ID (X-Auth-Client) headers. The store hash comes from the
 * credential's `shop` field. API: https://developer.bigcommerce.com/api-reference
 */
const BIGCOMMERCE_BASE = 'https://api.bigcommerce.com/stores'

function bigcommerceCreds(ctx: ConnectorContext): { accessToken: string; clientId: string; storeHash: string } {
  const accessToken = String(ctx.auth.accessToken || ctx.auth.apiKey || '')
  const clientId = String((ctx.auth as Record<string, unknown>).clientId || (ctx.auth as Record<string, unknown>).client_id || '')
  const storeHash = String((ctx.auth as Record<string, unknown>).shop || (ctx.auth as Record<string, unknown>).store_hash || (ctx.auth as Record<string, unknown>).storeHash || '')
  return { accessToken, clientId, storeHash }
}

function bigcommerceHeaders(accessToken: string, clientId: string, json = false): Record<string, string> {
  const headers: Record<string, string> = {
    'X-Auth-Token': accessToken,
    'X-Auth-Client': clientId,
    Accept: 'application/json',
  }
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

const bigcommerceConnector: ConnectorDefinition = {
  key: 'bigcommerce',
  name: 'BigCommerce',
  operations: {
    list_orders: {
      name: 'List Orders',
      description: 'List orders in the BigCommerce store',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const { accessToken, clientId, storeHash } = bigcommerceCreds(ctx)
        if (!accessToken || !clientId) return { data: null, error: 'BigCommerce access token (accessToken) and client ID (clientId) are required' }
        if (!storeHash) return { data: null, error: 'BigCommerce store hash is required (set as "shop" field)' }
        const limit = clampPageSize(Number(input.limit || 50), { fallback: 50, max: 250 })
        const params = new URLSearchParams({ limit: String(limit) })
        if (input.page) params.set('page', String(input.page))
        if (input.status_id) params.set('status_id', String(input.status_id))
        try {
          const response = await fetchWithoutRedirects(`${BIGCOMMERCE_BASE}/${encodeURIComponent(storeHash)}/v2/orders?${params.toString()}`, {
            method: 'GET',
            headers: bigcommerceHeaders(accessToken, clientId),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = typeof (data as Record<string, unknown>)?.message === 'string' ? String((data as Record<string, unknown>).message) : `BigCommerce API error ${response.status}`
            return { data, error: msg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { orders: Array.isArray(data) ? data : [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'BigCommerce request failed' } }
      },
    },
    get_order: {
      name: 'Get Order',
      description: 'Get a single BigCommerce order by ID',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const { accessToken, clientId, storeHash } = bigcommerceCreds(ctx)
        if (!accessToken || !clientId) return { data: null, error: 'BigCommerce access token and client ID are required' }
        if (!storeHash) return { data: null, error: 'BigCommerce store hash is required' }
        const orderId = String(input.order_id || '')
        if (!orderId) return { data: null, error: 'order_id is required' }
        try {
          const response = await fetchWithoutRedirects(`${BIGCOMMERCE_BASE}/${encodeURIComponent(storeHash)}/v2/orders/${encodeURIComponent(orderId)}`, {
            method: 'GET',
            headers: bigcommerceHeaders(accessToken, clientId),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = typeof (data as Record<string, unknown>)?.message === 'string' ? String((data as Record<string, unknown>).message) : `BigCommerce API error ${response.status}`
            return { data, error: msg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { order: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'BigCommerce request failed' } }
      },
    },
    list_products: {
      name: 'List Products',
      description: 'List products in the BigCommerce catalog',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const { accessToken, clientId, storeHash } = bigcommerceCreds(ctx)
        if (!accessToken || !clientId) return { data: null, error: 'BigCommerce access token and client ID are required' }
        if (!storeHash) return { data: null, error: 'BigCommerce store hash is required' }
        const limit = clampPageSize(Number(input.limit || 50), { fallback: 50, max: 250 })
        const params = new URLSearchParams({ limit: String(limit) })
        if (input.page) params.set('page', String(input.page))
        if (input.name) params.set('name', String(input.name))
        if (input.sku) params.set('sku', String(input.sku))
        try {
          const response = await fetchWithoutRedirects(`${BIGCOMMERCE_BASE}/${encodeURIComponent(storeHash)}/v3/catalog/products?${params.toString()}`, {
            method: 'GET',
            headers: bigcommerceHeaders(accessToken, clientId),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = typeof (data as Record<string, unknown>)?.message === 'string' ? String((data as Record<string, unknown>).message) : `BigCommerce API error ${response.status}`
            return { data, error: msg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { products: (data as Record<string, unknown>).data || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'BigCommerce request failed' } }
      },
    },
    get_product: {
      name: 'Get Product',
      description: 'Get a single BigCommerce product by ID',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const { accessToken, clientId, storeHash } = bigcommerceCreds(ctx)
        if (!accessToken || !clientId) return { data: null, error: 'BigCommerce access token and client ID are required' }
        if (!storeHash) return { data: null, error: 'BigCommerce store hash is required' }
        const productId = String(input.product_id || '')
        if (!productId) return { data: null, error: 'product_id is required' }
        try {
          const response = await fetchWithoutRedirects(`${BIGCOMMERCE_BASE}/${encodeURIComponent(storeHash)}/v3/catalog/products/${encodeURIComponent(productId)}`, {
            method: 'GET',
            headers: bigcommerceHeaders(accessToken, clientId),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = typeof (data as Record<string, unknown>)?.message === 'string' ? String((data as Record<string, unknown>).message) : `BigCommerce API error ${response.status}`
            return { data, error: msg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { product: (data as Record<string, unknown>).data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'BigCommerce request failed' } }
      },
    },
    update_order_status: {
      name: 'Update Order Status',
      description: 'Update an order status (PUT /v2/orders/{id}). Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const { accessToken, clientId, storeHash } = bigcommerceCreds(ctx)
        if (!accessToken || !clientId) return { data: null, error: 'BigCommerce access token and client ID are required' }
        if (!storeHash) return { data: null, error: 'BigCommerce store hash is required' }
        const orderId = String(input.order_id || '')
        if (!orderId) return { data: null, error: 'order_id is required' }
        const statusId = input.status_id
        if (statusId === undefined || statusId === null || statusId === '') return { data: null, error: 'status_id is required (the BigCommerce order status ID)' }
        const body = { status_id: Number(statusId) }
        try {
          const response = await fetchWithoutRedirects(`${BIGCOMMERCE_BASE}/${encodeURIComponent(storeHash)}/v2/orders/${encodeURIComponent(orderId)}`, {
            method: 'PUT',
            headers: bigcommerceHeaders(accessToken, clientId, true),
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = typeof (data as Record<string, unknown>)?.message === 'string' ? String((data as Record<string, unknown>).message) : `BigCommerce API error ${response.status}`
            return { data, error: msg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { order: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'BigCommerce request failed' } }
      },
    },
    create_product: {
      name: 'Create Product',
      description: 'Create a product in the BigCommerce catalog (POST /v3/catalog/products). Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const { accessToken, clientId, storeHash } = bigcommerceCreds(ctx)
        if (!accessToken || !clientId) return { data: null, error: 'BigCommerce access token and client ID are required' }
        if (!storeHash) return { data: null, error: 'BigCommerce store hash is required' }
        const name = String(input.name || '')
        if (!name) return { data: null, error: 'name is required' }
        const price = input.price
        if (price === undefined || price === null || price === '') return { data: null, error: 'price is required' }
        const product: Record<string, unknown> = { name, price: Number(price), type: String(input.type || 'physical') }
        if (input.sku) product.sku = String(input.sku)
        if (input.description) product.description = String(input.description)
        if (input.weight) product.weight = Number(input.weight)
        if (input.inventory_quantity !== undefined) product.inventory_level = Number(input.inventory_quantity)
        if (input.is_visible !== undefined) product.is_visible = Boolean(input.is_visible)
        if (input.categories && Array.isArray(input.categories)) product.categories = input.categories
        try {
          const response = await fetchWithoutRedirects(`${BIGCOMMERCE_BASE}/${encodeURIComponent(storeHash)}/v3/catalog/products`, {
            method: 'POST',
            headers: bigcommerceHeaders(accessToken, clientId, true),
            body: JSON.stringify(product),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = typeof (data as Record<string, unknown>)?.message === 'string' ? String((data as Record<string, unknown>).message) : `BigCommerce API error ${response.status}`
            return { data, error: msg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { product: (data as Record<string, unknown>).data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'BigCommerce request failed' } }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const { accessToken, clientId, storeHash } = bigcommerceCreds(ctx)
    if (!accessToken || !clientId || !storeHash) return false
    try {
      const response = await fetchWithoutRedirects(`${BIGCOMMERCE_BASE}/${encodeURIComponent(storeHash)}/v2/orders?limit=1`, {
        headers: bigcommerceHeaders(accessToken, clientId),
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) { recordProbeFailure('bigcommerce', probeError); return false }
  },
}

export default bigcommerceConnector
