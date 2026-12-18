// Square "new payment" event trigger provider.
//
// GET /v2/payments?begin_time={time}&sort_order=ASC lists payments created since the cursor, oldest first. Only payments
// that have COMPLETED are delivered, so a card that is still pending or was declined never fires a workflow. A payment
// that completes later is still picked up as long as it was created after the cursor.
// Sandbox credentials (environment "sandbox") use the sandbox host, the same as the Square connector.
//
// Baseline (cursor null): cursor at "now", nothing fires, no API call.
// Payload: payment id, amount (minor units), currency, status, source type, buyer email, receipt link, location, time.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { throwForProviderStatus } from './shared'
import { parseWindowCursor, pickFresh, startWindowCursor, str, toMs, type WindowCursor } from './window-cursor'

/** Completed payments created at or after the cursor, oldest first. Exported for tests. */
export function parseSquarePayments(body: unknown, cursor: WindowCursor) {
  const rows = body && typeof body === 'object' && Array.isArray((body as { payments?: unknown }).payments) ? (body as { payments: Record<string, unknown>[] }).payments : []
  return pickFresh(rows.filter(row => row.status === 'COMPLETED'), cursor,
    row => toMs(row.created_at),
    row => (typeof row.id === 'string' ? row.id : null),
    row => {
      const money = (row.amount_money && typeof row.amount_money === 'object' ? row.amount_money : {}) as { amount?: unknown; currency?: unknown }
      return {
        id: row.id,
        amount: typeof money.amount === 'number' ? money.amount : Number(money.amount) || 0,
        currency: str(money.currency, 10),
        status: str(row.status, 30), sourceType: str(row.source_type, 30),
        buyerEmail: str(row.buyer_email_address), receiptUrl: str(row.receipt_url, 1000),
        locationId: str(row.location_id, 100), orderId: str(row.order_id, 100), createdAt: str(row.created_at),
      }
    })
}

export const squareEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, _config, cursor): Promise<EventTriggerPollResult> {
    const token = String(ctx.auth.accessToken || ctx.auth.apiKey || '')
    if (!token) throw new EventTriggerPollError('auth', 'Square credential has no access token', 401)
    if (cursor === null || cursor === undefined) return { events: [], nextCursor: startWindowCursor() }
    const state = parseWindowCursor(cursor)
    const auth = ctx.auth as Record<string, unknown>
    const host = String(auth.environment || auth.sandbox || 'production') === 'sandbox' ? 'https://connect.squareupsandbox.com' : 'https://connect.squareup.com'
    const params = new URLSearchParams({ begin_time: new Date(state.since).toISOString(), sort_order: 'ASC', limit: '100' })
    const response = await fetchWithoutRedirects(`${host}/v2/payments?${params.toString()}`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}`, 'Square-Version': '2024-12-18', Accept: 'application/json' },
      signal: ctx.signal ?? AbortSignal.timeout(20_000),
    })
    const body = await readBoundedJson<unknown>(response)
    throwForProviderStatus('Square', response, body)
    const events = parseSquarePayments(body, state)
    return { events, nextCursor: events.length > 0 ? events[events.length - 1].cursor : state }
  },
}
