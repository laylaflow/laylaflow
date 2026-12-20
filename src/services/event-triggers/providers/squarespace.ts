// Squarespace "new order" event trigger provider.
//
// GET /1.0/commerce/orders?modifiedAfter={time}&modifiedBefore={now} lists orders changed in the window (Squarespace
// requires both bounds). A brand-new order is "modified" when it is created, and only orders CREATED after the cursor
// are delivered, so later edits to old orders never fire the trigger.
//
// Baseline (cursor null): cursor at "now", nothing fires, no API call.
// Payload: order id and number, created time, customer email, totals, fulfillment status, line item summary.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { throwForProviderStatus } from './shared'
import { parseWindowCursor, pickFresh, startWindowCursor, str, toMs, type WindowCursor } from './window-cursor'

export function parseSquarespaceOrders(body: unknown, cursor: WindowCursor) {
  const rows = body && typeof body === 'object' && Array.isArray((body as { result?: unknown }).result) ? (body as { result: Record<string, unknown>[] }).result : []
  return pickFresh(rows, cursor,
    row => toMs(row.createdOn),
    row => (typeof row.id === 'string' ? row.id : null),
    row => {
      const total = row.grandTotal && typeof row.grandTotal === 'object' ? row.grandTotal as Record<string, unknown> : {}
      const items = Array.isArray(row.lineItems) ? row.lineItems as Record<string, unknown>[] : []
      return {
        id: row.id, orderNumber: str(row.orderNumber), createdOn: str(row.createdOn), email: str(row.customerEmail),
        total: str(total.value), currency: str(total.currency), fulfillmentStatus: str(row.fulfillmentStatus),
        items: items.slice(0, 50).map(item => ({ name: str(item.productName), sku: str(item.sku), quantity: Number(item.quantity) || 0 })),
      }
    })
}

export const squarespaceEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, _config, cursor): Promise<EventTriggerPollResult> {
    const token = String(ctx.auth.accessToken || ctx.auth.apiKey || '')
    if (!token) throw new EventTriggerPollError('auth', 'Squarespace credential has no access token', 401)
    if (cursor === null || cursor === undefined) return { events: [], nextCursor: startWindowCursor() }
    const state = parseWindowCursor(cursor)
    const params = new URLSearchParams({ modifiedAfter: new Date(Math.max(0, state.since - 1000)).toISOString(), modifiedBefore: new Date().toISOString() })
    const response = await fetchWithoutRedirects(`https://api.squarespace.com/1.0/commerce/orders?${params.toString()}`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', 'User-Agent': 'LaylaFlow' },
      signal: ctx.signal ?? AbortSignal.timeout(20_000),
    })
    const body = await readBoundedJson<unknown>(response)
    throwForProviderStatus('Squarespace', response, body)
    const events = parseSquarespaceOrders(body, state)
    return { events, nextCursor: events.length > 0 ? events[events.length - 1].cursor : state }
  },
}
