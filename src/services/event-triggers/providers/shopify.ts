// Shopify "new order" event trigger provider.
//
// GET /admin/api/{version}/orders.json?status=any&since_id={lastId}&limit=250 returns orders with an id above the
// cursor. Order ids only ever grow, so the highest id seen is the cursor; the batch is sorted oldest first.
//
// Baseline (cursor null): one request for the newest order, so the cursor starts at its id and a new trigger never
// replays the shop's history. Payload: order id, name (#1001), email, totals, statuses, line item summary, customer.
// Never carries the Admin API token.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { vendorHost } from '@/services/connectors/host-safety'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { EVENT_TRIGGER_MAX_EVENTS_PER_POLL } from '../helpers'
import { throwForProviderStatus } from './shared'

// Same pinned REST version as the Shopify connector.
const SHOPIFY_API_VERSION = '2026-10'
const FIELDS = 'id,name,email,created_at,total_price,currency,financial_status,fulfillment_status,tags,note,line_items,customer'

export interface ShopifyCursor { lastId: string }

const asId = (value: unknown): bigint | null => {
  if (typeof value !== 'number' && typeof value !== 'string') return null
  try { return BigInt(value) } catch { return null }
}

/** Orders above the cursor, oldest first, capped to one poll's batch. Exported for tests. */
export function parseShopifyOrders(body: unknown, cursor: ShopifyCursor): { id: string; payload: Record<string, unknown>; cursor: unknown }[] {
  const rows = body && typeof body === 'object' && Array.isArray((body as { orders?: unknown }).orders) ? (body as { orders: Record<string, unknown>[] }).orders : []
  const floor = asId(cursor.lastId) ?? BigInt(0)
  const fresh: { id: bigint; order: Record<string, unknown> }[] = []
  for (const order of rows) {
    if (!order || typeof order !== 'object') continue
    const id = asId(order.id)
    if (id === null || id <= floor) continue
    fresh.push({ id, order })
  }
  fresh.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  return fresh.slice(0, EVENT_TRIGGER_MAX_EVENTS_PER_POLL).map(({ id, order }) => {
    const customer = order.customer && typeof order.customer === 'object' ? order.customer as Record<string, unknown> : {}
    const items = Array.isArray(order.line_items) ? order.line_items as Record<string, unknown>[] : []
    return {
      id: String(id),
      payload: {
        id: String(id),
        name: typeof order.name === 'string' ? order.name : '',
        email: typeof order.email === 'string' ? order.email : '',
        totalPrice: typeof order.total_price === 'string' ? order.total_price : '',
        currency: typeof order.currency === 'string' ? order.currency : '',
        financialStatus: typeof order.financial_status === 'string' ? order.financial_status : '',
        fulfillmentStatus: typeof order.fulfillment_status === 'string' ? order.fulfillment_status : '',
        tags: typeof order.tags === 'string' ? order.tags : '',
        note: typeof order.note === 'string' ? order.note.slice(0, 2000) : '',
        createdAt: typeof order.created_at === 'string' ? order.created_at : '',
        customerId: customer.id !== undefined ? String(customer.id) : '',
        customerName: [customer.first_name, customer.last_name].filter(part => typeof part === 'string' && part).join(' '),
        items: items.slice(0, 50).map(item => ({
          title: typeof item.title === 'string' ? item.title : '',
          sku: typeof item.sku === 'string' ? item.sku : '',
          quantity: typeof item.quantity === 'number' ? item.quantity : 0,
          price: typeof item.price === 'string' ? item.price : '',
        })),
      },
      cursor: { lastId: String(id) },
    }
  })
}

export const shopifyEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, _config, cursor): Promise<EventTriggerPollResult> {
    const token = String(ctx.auth.apiKey || ctx.auth.accessToken || '')
    if (!token) throw new EventTriggerPollError('auth', 'Shopify credential has no Admin API access token', 401)
    const auth = ctx.auth as Record<string, unknown>
    const shop = vendorHost(String(auth.shop || auth.username || ''), '.myshopify.com')
    if (!shop) throw new EventTriggerPollError('permanent', 'Shopify credential needs the shop domain (for example acme.myshopify.com)')
    const headers = { 'X-Shopify-Access-Token': token, Accept: 'application/json' }
    const base = `https://${shop}/admin/api/${SHOPIFY_API_VERSION}/orders.json`

    if (cursor === null || cursor === undefined) {
      const response = await fetchWithoutRedirects(`${base}?status=any&limit=1&fields=id`, { method: 'GET', headers, signal: ctx.signal ?? AbortSignal.timeout(20_000) })
      const body = await readBoundedJson<unknown>(response)
      throwForProviderStatus('Shopify', response, body)
      const rows = (body as { orders?: { id?: unknown }[] })?.orders
      const top = Array.isArray(rows) && rows.length > 0 ? asId(rows[0]?.id) : null
      return { events: [], nextCursor: { lastId: top === null ? '0' : String(top) } }
    }

    const parsed = typeof cursor === 'object' && cursor !== null ? (cursor as { lastId?: unknown }) : {}
    const lastId = typeof parsed.lastId === 'string' ? parsed.lastId : '0'
    const params = new URLSearchParams({ status: 'any', limit: '250', since_id: lastId, fields: FIELDS })
    const response = await fetchWithoutRedirects(`${base}?${params.toString()}`, { method: 'GET', headers, signal: ctx.signal ?? AbortSignal.timeout(20_000) })
    const body = await readBoundedJson<unknown>(response)
    throwForProviderStatus('Shopify', response, body)
    const events = parseShopifyOrders(body, { lastId })
    return { events, nextCursor: events.length > 0 ? events[events.length - 1].cursor : { lastId } }
  },
}
