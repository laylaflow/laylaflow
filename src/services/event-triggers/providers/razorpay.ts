// Razorpay "new payment" event trigger provider.
//
// GET https://api.razorpay.com/v1/payments?from={unix s}&to={unix s}&count=100&skip=N  (Basic key_id:key_secret)
// Razorpay filters by the time a payment was CREATED, so a payment that is authorised first and captured later
// (manual capture) is not seen as captured in time and is skipped; auto-capture accounts capture at once.
// Only `captured` payments fire. Amounts are in paise (the smallest unit), with a decimal string alongside.
//
// The key pair is read like the Razorpay connector: apiKey/key_id and password/key_secret.
// Baseline (cursor null): cursor at "now", nothing fires, no API call.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { throwForProviderStatus } from './shared'
import { parseWindowCursor, pickFresh, startWindowCursor, str, type WindowCursor } from './window-cursor'
import { decimalAmount } from './stripe'

const PAGE_SIZE = 100
const MAX_PAGES = 3
const record = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' ? value as Record<string, unknown> : {})

/** Captured payments from a Razorpay payments list. Exported for tests. */
export function parseRazorpayPayments(body: unknown, cursor: WindowCursor) {
  const list = record(body).items
  const rows = (Array.isArray(list) ? list as Record<string, unknown>[] : []).filter(row => record(row).status === 'captured')
  return pickFresh(rows, cursor,
    row => (typeof row.created_at === 'number' && Number.isFinite(row.created_at) ? row.created_at * 1000 : null),
    row => (typeof row.id === 'string' && row.id ? row.id : null),
    row => {
      const amount = typeof row.amount === 'number' && Number.isFinite(row.amount) ? row.amount : 0
      const currency = str(row.currency)
      return {
        id: row.id, amount, amountDecimal: decimalAmount(amount, currency || 'INR'), currency, method: str(row.method), orderId: str(row.order_id),
        email: str(row.email), contact: str(row.contact), description: str(row.description), notes: row.notes && typeof row.notes === 'object' && !Array.isArray(row.notes) ? row.notes : {},
        paidAt: new Date((row.created_at as number) * 1000).toISOString(),
      }
    })
}

export const razorpayEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, _config, cursor): Promise<EventTriggerPollResult> {
    const auth = ctx.auth as unknown as Record<string, unknown>
    const keyId = String(auth.apiKey || auth.key_id || '')
    const keySecret = String(auth.password || auth.key_secret || '')
    if (!keyId || !keySecret) throw new EventTriggerPollError('auth', 'Razorpay credential needs both the key id and the key secret', 401)
    if (cursor === null || cursor === undefined) return { events: [], nextCursor: startWindowCursor() }
    const state = parseWindowCursor(cursor)
    const from = Math.floor(state.since / 1000)
    const to = Math.max(from, Math.floor(Date.now() / 1000))
    const rows: unknown[] = []
    for (let page = 0; page < MAX_PAGES; page++) {
      const params = new URLSearchParams({ from: String(from), to: String(to), count: String(PAGE_SIZE), skip: String(page * PAGE_SIZE) })
      const response = await fetchWithoutRedirects(`https://api.razorpay.com/v1/payments?${params.toString()}`, {
        method: 'GET',
        headers: { Authorization: `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString('base64')}`, Accept: 'application/json' },
        signal: ctx.signal ?? AbortSignal.timeout(20_000),
      })
      const body = await readBoundedJson<unknown>(response)
      throwForProviderStatus('Razorpay', response, body)
      const items = Array.isArray(record(body).items) ? record(body).items as unknown[] : []
      rows.push(...items)
      if (items.length < PAGE_SIZE) break
    }
    const events = parseRazorpayPayments({ items: rows }, state)
    return { events, nextCursor: events.length > 0 ? events[events.length - 1].cursor : state }
  },
}
