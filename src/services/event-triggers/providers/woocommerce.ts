// WooCommerce "new order" event trigger provider.
//
// WooCommerce's REST API lives at the customer's store URL. We poll
// GET /wp-json/wc/v3/orders?per_page=50&orderby=date&order=desc using
// Basic auth (consumer_key:consumer_secret) and use the order id as the
// cursor. The store URL is the credential's `shop` field (same as the
// connector).
//
// Baseline (cursor null): cursor at "now", nothing fires, no API call — a
// new trigger never replays the store's existing orders.
//
// Payload: order id, status, total, currency, customer id, customer email,
// payment method, date_created. Never carries consumer_key/secret.

import { fetchToPublicHost } from '@/services/connectors/http-client'
import { publicHttpsBaseUrl } from '@/services/connectors/host-safety'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { EVENT_TRIGGER_MAX_EVENTS_PER_POLL } from '../helpers'
import { throwForProviderStatus } from './shared'

const SCAN_PAGE_SIZE = 50
const MAX_PAGES = 3
const MAX_TOTAL_LEN = 100

export interface WooCommerceCursor {
  lastId: string
}

function woocommerceBase(ctx: { auth: Record<string, unknown> }): string {
  // Customer-chosen host: https-only, public hosts only, polled through the DNS-pinned transport.
  const store = publicHttpsBaseUrl((ctx.auth as Record<string, unknown>).shop || (ctx.auth as Record<string, unknown>).site || '')
  return store ? `${store}/wp-json/wc/v3` : ''
}

/** Parse an orders-list response against the cursor. Exported for tests. */
export function parseWooCommerceOrdersResponse(
  body: unknown,
  cursor: WooCommerceCursor,
): { events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] } {
  const rows = Array.isArray(body) ? (body as Record<string, unknown>[]) : []
  const seen = new Set<string>([cursor.lastId])
  const candidates: { id: string; numericId: number; order: Record<string, unknown> }[] = []
  for (const raw of rows) {
    if (!raw || typeof raw !== 'object') continue
    const order = raw as Record<string, unknown>
    const id = typeof order.id === 'number' ? String(order.id) : ''
    if (!id || seen.has(id)) continue
    if (cursor.lastId && id === cursor.lastId) continue
    const numericId = Number(id)
    if (!Number.isFinite(numericId)) continue
    candidates.push({ id, numericId, order })
  }
  // Oldest first.
  candidates.sort((a, b) => a.numericId - b.numericId)
  const batch = candidates.slice(0, EVENT_TRIGGER_MAX_EVENTS_PER_POLL)
  const events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] = []
  for (const candidate of batch) {
    const order = candidate.order
    const billing = order.billing && typeof order.billing === 'object' ? (order.billing as Record<string, unknown>) : {}
    const total = typeof order.total === 'string' ? order.total : ''
    events.push({
      id: candidate.id,
      payload: {
        id: candidate.id,
        status: typeof order.status === 'string' ? order.status : '',
        total: total.slice(0, MAX_TOTAL_LEN),
        currency: typeof order.currency === 'string' ? order.currency : '',
        customerId: typeof order.customer_id === 'number' ? order.customer_id : 0,
        customerEmail: typeof billing.email === 'string' ? billing.email : '',
        customerName: `${typeof billing.first_name === 'string' ? billing.first_name : ''} ${typeof billing.last_name === 'string' ? billing.last_name : ''}`.trim(),
        paymentMethod: typeof order.payment_method === 'string' ? order.payment_method : '',
        paymentMethodTitle: typeof order.payment_method_title === 'string' ? order.payment_method_title : '',
        dateCreated: typeof order.date_created === 'string' ? order.date_created : '',
      },
      cursor: { lastId: candidate.id },
    })
  }
  return { events }
}

export const woocommerceEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, _config, cursor): Promise<EventTriggerPollResult> {
    const base = woocommerceBase(ctx)
    if (!base) throw new EventTriggerPollError('permanent', 'WooCommerce trigger needs the store URL on the credential (set "shop")')
    const key = String(ctx.auth.apiKey || (ctx.auth as Record<string, unknown>).consumer_key || '')
    const secret = String(ctx.auth.password || (ctx.auth as Record<string, unknown>).consumer_secret || '')
    if (!key || !secret) throw new EventTriggerPollError('auth', 'WooCommerce credential needs a consumer_key and consumer_secret', 401)

    // Baseline: cursor at "now", nothing fires, nothing is fetched.
    if (cursor === null || cursor === undefined) {
      return { events: [], nextCursor: { lastId: '' } }
    }

    const parsed = typeof cursor === 'object' && cursor !== null ? (cursor as { lastId?: unknown }) : {}
    const lastId = typeof parsed.lastId === 'string' ? parsed.lastId : ''

    const rows: Record<string, unknown>[] = []
    for (let page = 1; page <= MAX_PAGES; page++) {
      const response = await fetchToPublicHost(`${base}/orders?per_page=${SCAN_PAGE_SIZE}&orderby=date&order=desc&page=${page}`, {
        method: 'GET',
        headers: { Authorization: 'Basic ' + Buffer.from(`${key}:${secret}`).toString('base64'), Accept: 'application/json' },
        signal: ctx.signal ?? AbortSignal.timeout(20_000),
      })
      const body = await readBoundedJson<unknown>(response)
      throwForProviderStatus('WooCommerce', response, body, { notFoundIsPermanent: true })
      const pageRows = Array.isArray(body) ? (body as Record<string, unknown>[]) : []
      rows.push(...pageRows)
      if (pageRows.length === 0 || pageRows.length < SCAN_PAGE_SIZE) break
      if (parseWooCommerceOrdersResponse(rows, { lastId }).events.length >= EVENT_TRIGGER_MAX_EVENTS_PER_POLL) break
    }
    const { events } = parseWooCommerceOrdersResponse(rows, { lastId })
    const nextCursor = events.length > 0 ? events[events.length - 1].cursor : { lastId }
    return { events, nextCursor }
  },
}
