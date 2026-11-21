// BigCommerce "new order" event trigger provider.
//
// GET /stores/{store_hash}/v2/orders supports page/limit and explicit
// date_created descending order. Scan older pages until the stored numeric
// order id is reached.
// The store hash lives on the credential (`store_hash` field); auth uses
// `X-Auth-Token` (the access token) + `X-Auth-Client` (the client id) headers.
//
// The first poll snapshots the newest page without emitting historical orders.
//
// Payload: order id, status, total, currency, customer id, customer email,
// payment status, date_created. Never carries the BigCommerce tokens.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { EVENT_TRIGGER_MAX_EVENTS_PER_POLL } from '../helpers'
import { selectEventsAfterCursor, throwForProviderStatus } from './shared'

const BIGCOMMERCE_BASE = 'https://api.bigcommerce.com'
const MAX_TOTAL_LEN = 100

export interface BigCommerceCursor {
  lastId: string
}

function bigcommerceStoreHash(ctx: { auth: Record<string, unknown> }): string {
  return String((ctx.auth as Record<string, unknown>).store_hash || (ctx.auth as Record<string, unknown>).storeHash || (ctx.auth as Record<string, unknown>).store || '')
}

/** Parse a BigCommerce orders-list response against the cursor. Exported for tests. */
export function parseBigCommerceOrdersResponse(
  body: unknown,
  cursor: BigCommerceCursor,
  limit = EVENT_TRIGGER_MAX_EVENTS_PER_POLL,
): { events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] } {
  const rows = Array.isArray(body) ? (body as Record<string, unknown>[]) : []
  const seen = new Set<string>()
  const candidates: { id: string; numericId: number; order: Record<string, unknown> }[] = []
  for (const raw of rows) {
    if (!raw || typeof raw !== 'object') continue
    const order = raw as Record<string, unknown>
    const id = typeof order.id === 'number' ? String(order.id) : (typeof order.id === 'string' && /^\d+$/.test(order.id) ? order.id : '')
    if (!id || seen.has(id)) continue
    const numericId = Number(id)
    if (!Number.isFinite(numericId)) continue
    seen.add(id)

    candidates.push({ id, numericId, order })
  }
  // Oldest first.
  candidates.sort((a, b) => a.numericId - b.numericId)
  const batch = selectEventsAfterCursor(candidates, cursor.lastId, limit)
  const events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] = []
  for (const candidate of batch) {
    const order = candidate.order
    const billing = order.billing_address && typeof order.billing_address === 'object' ? (order.billing_address as Record<string, unknown>) : {}
    const total = typeof order.total_inc_tax === 'string' ? order.total_inc_tax : (typeof order.total_ex_tax === 'string' ? order.total_ex_tax : '')
    events.push({
      id: candidate.id,
      payload: {
        id: candidate.id,
        status: typeof order.status === 'string' ? order.status : '',
        statusId: typeof order.status_id === 'number' ? order.status_id : null,
        total: total.slice(0, MAX_TOTAL_LEN),
        currency: typeof order.currency_code === 'string' ? order.currency_code : (typeof order.default_currency_code === 'string' ? order.default_currency_code : ''),
        customerId: typeof order.customer_id === 'number' ? order.customer_id : null,
        customerEmail: typeof billing.email === 'string' ? billing.email : '',
        customerName: `${typeof billing.first_name === 'string' ? billing.first_name : ''} ${typeof billing.last_name === 'string' ? billing.last_name : ''}`.trim(),
        paymentStatus: typeof order.payment_status === 'string' ? order.payment_status : '',
        dateCreated: typeof order.date_created === 'string' ? order.date_created : '',
      },
      cursor: { lastId: candidate.id },
    })
  }
  return { events }
}

export const bigcommerceEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, _config, cursor): Promise<EventTriggerPollResult> {
    const token = String(ctx.auth.apiKey || ctx.auth.accessToken || (ctx.auth as Record<string, unknown>).access_token || '')
    if (!token) throw new EventTriggerPollError('auth', 'BigCommerce credential has no access token', 401)
    const clientId = String(ctx.auth.clientId || ctx.auth.client_id || (ctx.auth as Record<string, unknown>).client_id || ctx.auth.username || '')
    if (!clientId) throw new EventTriggerPollError('auth', 'BigCommerce credential has no client id', 401)
    const storeHash = bigcommerceStoreHash(ctx)
    if (!storeHash) throw new EventTriggerPollError('permanent', 'BigCommerce trigger needs the store_hash on the credential')

    const baseline = cursor === null || cursor === undefined

    const parsed = typeof cursor === 'object' && cursor !== null ? (cursor as { lastId?: unknown }) : {}
    const lastId = typeof parsed.lastId === 'string' ? parsed.lastId : ''

    const allOrders: Record<string, unknown>[] = []
    let foundCursor = !lastId
    let lastPageWasFull = false
    for (let page = 1; page <= (baseline ? 1 : 20); page++) {
      const response = await fetchWithoutRedirects(
        `${BIGCOMMERCE_BASE}/stores/${encodeURIComponent(storeHash)}/v2/orders?limit=250&page=${page}&sort=date_created%3Adesc`,
        {
          method: 'GET',
          headers: { 'X-Auth-Token': token, 'X-Auth-Client': clientId, Accept: 'application/json' },
          signal: ctx.signal ?? AbortSignal.timeout(20_000),
        },
      )
      const body = await readBoundedJson<unknown>(response)
      throwForProviderStatus('BigCommerce', response, body, { notFoundIsPermanent: true })
      const rows = Array.isArray(body) ? body as Record<string, unknown>[] : []
      allOrders.push(...rows)
      if (lastId && rows.some(order => order && String(order.id) === lastId)) {
        foundCursor = true
        break
      }
      lastPageWasFull = rows.length >= 250
      if (baseline || !lastPageWasFull) break
    }

    if (!baseline && lastId && !foundCursor && lastPageWasFull) {
      throw new EventTriggerPollError('server', 'BigCommerce order backlog exceeds the bounded pagination window; retrying without advancing the cursor')
    }
    const { events } = parseBigCommerceOrdersResponse(allOrders, { lastId }, baseline ? Number.POSITIVE_INFINITY : undefined)
    if (baseline) {
      return { events: [], nextCursor: events.length > 0 ? events[events.length - 1].cursor : { lastId } }
    }
    const nextCursor = events.length > 0 ? events[events.length - 1].cursor : { lastId }
    return { events, nextCursor }
  },
}
