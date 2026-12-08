import { fetchWithoutRedirects } from './http-client'
import { vendorHost } from './host-safety'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * Shopify connector — uses the Admin REST API with an access token issued by a
 * Shopify App (Custom App or OAuth). Auth: the `X-Shopify-Access-Token` header.
 * The shop myshopify domain is stored on the credential as `shop` so
 * the same credential can serve a single shop. API:
 * https://shopify.dev/docs/api/admin-rest
 *
 * Only operations that the 150-template library needs are wired: get_order,
 * update_order_tags, list_orders, get_product,
 * update_product (inventory), and create_fulfillment. Each writes data only
 * against the user's own shop; no public webhooks are subscribed here (the
 * existing webhook_trigger node is the right way to receive Shopify webhooks).
 */
// Shopify's REST Admin API is legacy (new public apps must use GraphQL).
// Keep this pinned to the currently supported stable REST version for existing
// installations; migrate this connector's operations to GraphQL separately.
const SHOPIFY_API_VERSION = '2026-10'

const shopifyConnector: ConnectorDefinition = {
  key: 'shopify',
  name: 'Shopify',
  operations: {
    get_order: {
      name: 'Get Order',
      description: 'Get a single Shopify order by id (numeric id or #1001 name)',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const { token, shop } = shopifyAuth(ctx)
        if (!token) return { data: null, error: 'Shopify Admin API access token is required' }
        if (!shop) return { data: null, error: 'Shop domain (shop) is required' }
        const orderId = String(input.order_id || '')
        if (!orderId) return { data: null, error: 'order_id is required' }

        try {
          const url = `https://${shop}/admin/api/${SHOPIFY_API_VERSION}/orders/${encodeURIComponent(orderId)}.json?fields=id,name,email,total_price,currency,financial_status,fulfillment_status,tags,line_items,customer`
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: { 'X-Shopify-Access-Token': token, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = (data as Record<string, unknown>)?.error as string
            return { data, error: msg || `Shopify API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: (data as Record<string, unknown>).order }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Shopify request failed' }
        }
      },
    },
    list_orders: {
      name: 'List Orders',
      description: 'List recent Shopify orders (default 25, max 250 per Shopify)',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const { token, shop } = shopifyAuth(ctx)
        if (!token) return { data: null, error: 'Shopify Admin API access token is required' }
        if (!shop) return { data: null, error: 'Shop domain (shop) is required' }
        const limit = clampPageSize(Number(input.limit || 25), { fallback: 25, max: 250 })
        const status = String(input.status || 'any')
        const params = new URLSearchParams({ limit: String(limit), status })
        if (input.financial_status) params.set('financial_status', String(input.financial_status))

        try {
          const response = await fetchWithoutRedirects(`https://${shop}/admin/api/${SHOPIFY_API_VERSION}/orders.json?${params.toString()}`, {
            method: 'GET',
            headers: { 'X-Shopify-Access-Token': token, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = (data as Record<string, unknown>)?.error as string
            return { data, error: msg || `Shopify API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { orders: (data as Record<string, unknown>).orders || [] } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Shopify request failed' }
        }
      },
    },
    update_order_tags: {
      name: 'Update Order Tags',
      description: 'Append or replace tags on a Shopify order. Writes data: put a Human Approval step before this in the workflow.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const { token, shop } = shopifyAuth(ctx)
        if (!token) return { data: null, error: 'Shopify Admin API access token is required' }
        if (!shop) return { data: null, error: 'Shop domain (shop) is required' }
        const orderId = String(input.order_id || '')
        if (!orderId) return { data: null, error: 'order_id is required' }
        const tags = String(input.tags || '')
        if (!tags) return { data: null, error: 'tags is required' }

        try {
          const response = await fetchWithoutRedirects(`https://${shop}/admin/api/${SHOPIFY_API_VERSION}/orders/${encodeURIComponent(orderId)}.json`, {
            method: 'PUT',
            headers: { 'X-Shopify-Access-Token': token, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({ order: { id: Number(orderId), tags } }),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = (data as Record<string, unknown>)?.error as string
            return { data, error: msg || `Shopify API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { order: (data as Record<string, unknown>).order, tags } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Shopify request failed' }
        }
      },
    },
    get_product: {
      name: 'Get Product',
      description: 'Get a single Shopify product (with variants and inventory)',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const { token, shop } = shopifyAuth(ctx)
        if (!token) return { data: null, error: 'Shopify Admin API access token is required' }
        if (!shop) return { data: null, error: 'Shop domain (shop) is required' }
        const productId = String(input.product_id || '')
        if (!productId) return { data: null, error: 'product_id is required' }

        try {
          const response = await fetchWithoutRedirects(`https://${shop}/admin/api/${SHOPIFY_API_VERSION}/products/${encodeURIComponent(productId)}.json`, {
            method: 'GET',
            headers: { 'X-Shopify-Access-Token': token, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = (data as Record<string, unknown>)?.error as string
            return { data, error: msg || `Shopify API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: (data as Record<string, unknown>).product }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Shopify request failed' }
        }
      },
    },
    list_products: {
      name: 'List Products',
      description: 'List recent Shopify products (default 25, max 250)',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const { token, shop } = shopifyAuth(ctx)
        if (!token) return { data: null, error: 'Shopify Admin API access token is required' }
        if (!shop) return { data: null, error: 'Shop domain (shop) is required' }
        const limit = clampPageSize(Number(input.limit || 25), { fallback: 25, max: 250 })

        try {
          const response = await fetchWithoutRedirects(`https://${shop}/admin/api/${SHOPIFY_API_VERSION}/products.json?limit=${limit}`, {
            method: 'GET',
            headers: { 'X-Shopify-Access-Token': token, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = (data as Record<string, unknown>)?.error as string
            return { data, error: msg || `Shopify API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { products: (data as Record<string, unknown>).products || [] } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Shopify request failed' }
        }
      },
    },
    update_product_inventory: {
      name: 'Update Product Variant Inventory',
      description: 'Set the available quantity at a location for a product variant. Writes data: put a Human Approval step before this in the workflow.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const { token, shop } = shopifyAuth(ctx)
        if (!token) return { data: null, error: 'Shopify Admin API access token is required' }
        if (!shop) return { data: null, error: 'Shop domain (shop) is required' }
        const inventoryItemId = String(input.inventory_item_id || '')
        const locationId = String(input.location_id || '')
        const available = input.available
        if (!inventoryItemId || !locationId) return { data: null, error: 'inventory_item_id and location_id are required' }
        if (available === undefined || available === null || Number.isNaN(Number(available))) return { data: null, error: 'available (a non-negative integer) is required' }

        try {
          const response = await fetchWithoutRedirects(`https://${shop}/admin/api/${SHOPIFY_API_VERSION}/inventory_levels/set.json`, {
            method: 'POST',
            headers: { 'X-Shopify-Access-Token': token, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({ location_id: Number(locationId), inventory_item_id: Number(inventoryItemId), available: Number(available) }),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = (data as Record<string, unknown>)?.error as string
            return { data, error: msg || `Shopify API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { inventory_level: (data as Record<string, unknown>).inventory_level } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Shopify request failed' }
        }
      },
    },
    create_fulfillment: {
      name: 'Create Fulfillment',
      description: 'Create a fulfillment for a Shopify fulfillment order with tracking details. Writes data: put a Human Approval step before this in the workflow.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const { token, shop } = shopifyAuth(ctx)
        if (!token) return { data: null, error: 'Shopify Admin API access token is required' }
        if (!shop) return { data: null, error: 'Shop domain (shop) is required' }
        const fulfillmentOrderId = Number(input.fulfillment_order_id)
        const trackingNumber = String(input.tracking_number || '').trim()
        const trackingUrl = String(input.tracking_url || '').trim()
        const trackingCompany = String(input.tracking_company || '').trim()
        if (!Number.isSafeInteger(fulfillmentOrderId) || fulfillmentOrderId <= 0) {
          return { data: null, error: 'fulfillment_order_id (a positive integer) is required' }
        }
        if (!trackingNumber) return { data: null, error: 'tracking_number is required' }

        const fulfillment: Record<string, unknown> = {
          line_items_by_fulfillment_order: [{ fulfillment_order_id: fulfillmentOrderId }],
          tracking_info: {
            number: trackingNumber,
            ...(trackingUrl ? { url: trackingUrl } : {}),
            ...(trackingCompany ? { company: trackingCompany } : {}),
          },
          notify_customer: true,
        }
        if (input.line_items !== undefined) {
          if (!Array.isArray(input.line_items) || input.line_items.length === 0) {
            return { data: null, error: 'line_items must be a non-empty array when provided' }
          }
          const fulfillmentOrderLineItems: Array<{ id: number; quantity: number }> = []
          for (const item of input.line_items) {
            if (!item || typeof item !== 'object' || Array.isArray(item)) {
              return { data: null, error: 'line_items must contain objects with positive id and quantity values' }
            }
            const row = item as Record<string, unknown>
            const id = Number(row.id)
            const quantity = Number(row.quantity)
            if (!Number.isSafeInteger(id) || id <= 0 || !Number.isSafeInteger(quantity) || quantity <= 0) {
              return { data: null, error: 'Each line item requires a positive integer id and quantity' }
            }
            fulfillmentOrderLineItems.push({ id, quantity })
          }
          fulfillment.line_items_by_fulfillment_order = [{
            fulfillment_order_id: fulfillmentOrderId,
            fulfillment_order_line_items: fulfillmentOrderLineItems,
          }]
        }

        try {
          const response = await fetchWithoutRedirects(`https://${shop}/admin/api/${SHOPIFY_API_VERSION}/fulfillments.json`, {
            method: 'POST',
            headers: { 'X-Shopify-Access-Token': token, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({ fulfillment }),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = (data as Record<string, unknown>)?.error as string
            return { data, error: msg || `Shopify API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { fulfillment: (data as Record<string, unknown>).fulfillment } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Shopify request failed' }
        }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const { token, shop } = shopifyAuth(ctx)
    if (!token || !shop) return false
    try {
      // The shop endpoint returns the shop resource; a 200 means the access token
      // is valid for this shop. A 401/403 means the token is bad or wrong scope.
      const response = await fetchWithoutRedirects(`https://${shop}/admin/api/${SHOPIFY_API_VERSION}/shop.json`, {
        headers: { 'X-Shopify-Access-Token': token, Accept: 'application/json' },
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) {
      recordProbeFailure('shopify', probeError)
      return false
    }
  },
}

/** Pull the access token and the shop myshopify domain out of the credential. */
function shopifyAuth(ctx: ConnectorContext): { token: string; shop: string } {
  const token = String(ctx.auth.apiKey || ctx.auth.accessToken || '')
  // The shop domain is stored either on auth (basic_auth username, or a
  // dedicated `shop` field) or passed per-call in the input. We normalise to
  // the bare myshopify.com form without protocol or trailing slash.
  const rawShop = String((ctx.auth as Record<string, unknown>).shop || (ctx.auth as Record<string, unknown>).username || '')
  const shop = normalizeShop(rawShop)
  return { token, shop }
}

/**
 * Bare "acme" or "acme.myshopify.com" (optionally with https:// and a trailing slash) -> the
 * myshopify.com host. Anything else ('' returned) would let the credential's shop field choose
 * which host receives the Admin API token, so it is rejected, not forwarded.
 */
function normalizeShop(shop: string): string {
  return vendorHost(shop, '.myshopify.com')
}

export default shopifyConnector
