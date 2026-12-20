// Paystack "new payment" event trigger provider.
//
// GET https://api.paystack.co/transaction?status=success&perPage=100&page=N&from={ISO time}
// Newest first. Paystack's `from` filters on when the transaction was CREATED, but a payment is created when checkout
// opens and only succeeds later, so the request looks back one day and the trigger keeps only payments whose `paid_at`
// is at or after the cursor. Pages (max 3) until a page reaches payments older than the window.
//
// This is the polling alternative to the webhook trigger, for businesses that cannot set a webhook URL on their
// Paystack dashboard. Amounts: Paystack reports the smallest currency unit (kobo for NGN); the payload carries both.
//
// Baseline (cursor null): cursor at "now", nothing fires, no API call.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { throwForProviderStatus } from './shared'
import { parseWindowCursor, pickFresh, startWindowCursor, str, toMs, type WindowCursor } from './window-cursor'
import { decimalAmount } from './stripe'

const PAGE_SIZE = 100
const MAX_PAGES = 3
const LOOKBACK_MS = 24 * 3_600_000

const record = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' ? value as Record<string, unknown> : {})

/** Successful payments from a Paystack transaction list. Exported for tests. */
export function parsePaystackTransactions(body: unknown, cursor: WindowCursor) {
  const list = record(body).data
  const rows = (Array.isArray(list) ? list as Record<string, unknown>[] : []).filter(row => record(row).status === 'success')
  return pickFresh(rows, cursor,
    row => toMs(row.paid_at ?? row.paidAt),
    row => (typeof row.id === 'number' || (typeof row.id === 'string' && row.id) ? String(row.id) : null),
    row => {
      const amount = typeof row.amount === 'number' && Number.isFinite(row.amount) ? row.amount : 0
      const currency = str(row.currency)
      const customer = record(row.customer)
      return {
        id: String(row.id), reference: str(row.reference), amount, amountDecimal: decimalAmount(amount, currency || 'NGN'), currency,
        channel: str(row.channel), email: str(customer.email), customerCode: str(customer.customer_code),
        paidAt: str(row.paid_at ?? row.paidAt), metadata: row.metadata && typeof row.metadata === 'object' ? row.metadata : {},
      }
    })
}

export const paystackEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, _config, cursor): Promise<EventTriggerPollResult> {
    const token = String(ctx.auth.apiKey || '')
    if (!token) throw new EventTriggerPollError('auth', 'Paystack credential has no secret key', 401)
    if (cursor === null || cursor === undefined) return { events: [], nextCursor: startWindowCursor() }
    const state = parseWindowCursor(cursor)
    const from = new Date(Math.max(0, state.since - LOOKBACK_MS)).toISOString()
    const rows: unknown[] = []
    for (let page = 1; page <= MAX_PAGES; page++) {
      const params = new URLSearchParams({ status: 'success', perPage: String(PAGE_SIZE), page: String(page), from })
      const response = await fetchWithoutRedirects(`https://api.paystack.co/transaction?${params.toString()}`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        signal: ctx.signal ?? AbortSignal.timeout(20_000),
      })
      const body = await readBoundedJson<unknown>(response)
      throwForProviderStatus('Paystack', response, body)
      const batch = Array.isArray(record(body).data) ? record(body).data as unknown[] : []
      rows.push(...batch)
      if (batch.length < PAGE_SIZE) break
    }
    const events = parsePaystackTransactions({ data: rows }, state)
    return { events, nextCursor: events.length > 0 ? events[events.length - 1].cursor : state }
  },
}
