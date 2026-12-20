// Square "new payment" event trigger provider.
//
// GET {connect.squareup.com | connect.squareupsandbox.com}/v2/payments?begin_time={ISO}&sort_order=ASC&limit=100
// Square filters by the time a payment was CREATED, so a payment that is authorised first and completed later (delayed
// capture) is not seen as completed in time and is skipped; card-present and ordinary online payments complete at once.
// Only COMPLETED payments fire. Amounts are the smallest currency unit, with a decimal string alongside.
//
// The credential's `environment`/`sandbox` field picks the sandbox host, exactly like the Square connector.
// Baseline (cursor null): cursor at "now", nothing fires, no API call.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { throwForProviderStatus } from './shared'
import { parseWindowCursor, pickFresh, startWindowCursor, str, toMs, type WindowCursor } from './window-cursor'
import { decimalAmount } from './stripe'

const MAX_PAGES = 3
const record = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' ? value as Record<string, unknown> : {})

/** Completed payments from a Square payments list. Exported for tests. */
export function parseSquarePayments(body: unknown, cursor: WindowCursor) {
  const list = record(body).payments
  const rows = (Array.isArray(list) ? list as Record<string, unknown>[] : []).filter(row => record(row).status === 'COMPLETED')
  return pickFresh(rows, cursor, row => toMs(row.created_at), row => (typeof row.id === 'string' && row.id ? row.id : null), row => {
    const money = record(row.amount_money)
    const amount = typeof money.amount === 'number' && Number.isFinite(money.amount) ? money.amount : 0
    const currency = str(money.currency)
    return {
      id: row.id, amount, amountDecimal: decimalAmount(amount, currency || 'USD'), currency, status: str(row.status), sourceType: str(row.source_type),
      orderId: str(row.order_id), locationId: str(row.location_id), customerId: str(row.customer_id), buyerEmail: str(row.buyer_email_address),
      receiptUrl: str(row.receipt_url, 500), createdAt: str(row.created_at),
    }
  })
}

export const squareEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, _config, cursor): Promise<EventTriggerPollResult> {
    const auth = ctx.auth as unknown as Record<string, unknown>
    const token = String(auth.accessToken || auth.apiKey || '')
    if (!token) throw new EventTriggerPollError('auth', 'Square credential has no access token', 401)
    if (cursor === null || cursor === undefined) return { events: [], nextCursor: startWindowCursor() }
    const state = parseWindowCursor(cursor)
    const sandbox = String(auth.environment || auth.sandbox || '').toLowerCase()
    const base = sandbox === 'sandbox' || sandbox === 'true' ? 'https://connect.squareupsandbox.com' : 'https://connect.squareup.com'

    const rows: unknown[] = []
    let next = ''
    for (let page = 0; page < MAX_PAGES; page++) {
      const params = new URLSearchParams({ begin_time: new Date(state.since).toISOString(), sort_order: 'ASC', limit: '100' })
      if (next) params.set('cursor', next)
      const response = await fetchWithoutRedirects(`${base}/v2/payments?${params.toString()}`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}`, 'Square-Version': '2024-12-18', Accept: 'application/json' },
        signal: ctx.signal ?? AbortSignal.timeout(20_000),
      })
      const body = await readBoundedJson<unknown>(response)
      throwForProviderStatus('Square', response, body)
      if (Array.isArray(record(body).payments)) rows.push(...record(body).payments as unknown[])
      next = typeof record(body).cursor === 'string' ? String(record(body).cursor) : ''
      if (!next) break
    }
    const events = parseSquarePayments({ payments: rows }, state)
    return { events, nextCursor: events.length > 0 ? events[events.length - 1].cursor : state }
  },
}
