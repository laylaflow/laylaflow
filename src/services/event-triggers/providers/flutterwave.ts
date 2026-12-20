// Flutterwave "new payment" event trigger provider.
//
// GET https://api.flutterwave.com/v3/transactions?status=successful&from=YYYY-MM-DD&to=YYYY-MM-DD&page=N&per_page=100
// Flutterwave filters by calendar day only, so the request covers yesterday through today (UTC) and the trigger keeps
// the successful payments created at or after the cursor. Pages (max 3) until a page is short.
//
// This is the polling alternative to the webhook trigger, for businesses that cannot set a webhook URL on their
// Flutterwave dashboard. Amounts are in whole currency units.
//
// Baseline (cursor null): cursor at "now", nothing fires, no API call.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { throwForProviderStatus } from './shared'
import { parseWindowCursor, pickFresh, startWindowCursor, str, toMs, type WindowCursor } from './window-cursor'

const PAGE_SIZE = 100
const MAX_PAGES = 3
const DAY_MS = 24 * 3_600_000

const record = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' ? value as Record<string, unknown> : {})
const day = (ms: number): string => new Date(ms).toISOString().slice(0, 10)

/** Successful payments from a Flutterwave transaction list. Exported for tests. */
export function parseFlutterwaveTransactions(body: unknown, cursor: WindowCursor) {
  const list = record(body).data
  const rows = (Array.isArray(list) ? list as Record<string, unknown>[] : []).filter(row => record(row).status === 'successful')
  return pickFresh(rows, cursor,
    row => toMs(row.created_at),
    row => (typeof row.id === 'number' || (typeof row.id === 'string' && row.id) ? String(row.id) : null),
    row => {
      const customer = record(row.customer)
      return {
        id: String(row.id), reference: str(row.tx_ref), flwRef: str(row.flw_ref), amount: typeof row.amount === 'number' && Number.isFinite(row.amount) ? row.amount : null,
        currency: str(row.currency), paymentType: str(row.payment_type), email: str(customer.email), name: str(customer.name), phone: str(customer.phone_number),
        paidAt: str(row.created_at),
      }
    })
}

export const flutterwaveEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, _config, cursor): Promise<EventTriggerPollResult> {
    const token = String(ctx.auth.apiKey || '')
    if (!token) throw new EventTriggerPollError('auth', 'Flutterwave credential has no secret key', 401)
    if (cursor === null || cursor === undefined) return { events: [], nextCursor: startWindowCursor() }
    const state = parseWindowCursor(cursor)
    const now = Date.now()
    const rows: unknown[] = []
    for (let page = 1; page <= MAX_PAGES; page++) {
      const params = new URLSearchParams({ status: 'successful', from: day(Math.min(state.since, now) - DAY_MS), to: day(now), page: String(page), per_page: String(PAGE_SIZE) })
      const response = await fetchWithoutRedirects(`https://api.flutterwave.com/v3/transactions?${params.toString()}`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        signal: ctx.signal ?? AbortSignal.timeout(20_000),
      })
      const body = await readBoundedJson<unknown>(response)
      throwForProviderStatus('Flutterwave', response, body)
      const batch = Array.isArray(record(body).data) ? record(body).data as unknown[] : []
      rows.push(...batch)
      if (batch.length < PAGE_SIZE) break
    }
    const events = parseFlutterwaveTransactions({ data: rows }, state)
    return { events, nextCursor: events.length > 0 ? events[events.length - 1].cursor : state }
  },
}
