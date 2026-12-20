// Stripe "new payment" event trigger provider.
//
// GET /v1/events?type=charge.succeeded&created[gte]={time} lists successful charges at the moment they succeeded.
// Reading events instead of charges matters: a charge created as "pending" (bank debits, wallets) keeps its original
// creation time when it later succeeds, so a creation-time cursor would miss it. Stripe keeps events for 30 days.
//
// Baseline (cursor null): cursor at "now", nothing fires, no API call. Payload: charge id, amount in the smallest
// currency unit and as a decimal string, currency, customer, billing email and name, description, receipt link.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { throwForProviderStatus } from './shared'
import { parseWindowCursor, pickFresh, startWindowCursor, str, type WindowCursor } from './window-cursor'

// Currencies Stripe counts with no minor unit (amount is already whole units).
const ZERO_DECIMAL = new Set(['bif', 'clp', 'djf', 'gnf', 'jpy', 'kmf', 'krw', 'mga', 'pyg', 'rwf', 'ugx', 'vnd', 'vuv', 'xaf', 'xof', 'xpf'])
const THREE_DECIMAL = new Set(['bhd', 'iqd', 'jod', 'kwd', 'lyd', 'omr', 'tnd'])

export function decimalAmount(amount: number, currency: string): string {
  const code = currency.toLowerCase()
  const places = ZERO_DECIMAL.has(code) ? 0 : THREE_DECIMAL.has(code) ? 3 : 2
  return (amount / 10 ** places).toFixed(places)
}

/** Successful charges from a list of Stripe events. Exported for tests. */
export function parseStripeEvents(body: unknown, cursor: WindowCursor) {
  const events = body && typeof body === 'object' && Array.isArray((body as { data?: unknown }).data) ? (body as { data: Record<string, unknown>[] }).data : []
  const charges = events
    .filter(event => event && event.type === 'charge.succeeded' && typeof event.created === 'number')
    .map(event => ({ at: (event.created as number) * 1000, charge: ((event.data as { object?: Record<string, unknown> } | undefined)?.object ?? {}) as Record<string, unknown> }))
    .filter(item => typeof item.charge.id === 'string')
  return pickFresh(charges, cursor, item => item.at, item => item.charge.id as string, ({ charge, at }) => {
    const amount = typeof charge.amount === 'number' ? charge.amount : 0
    const currency = typeof charge.currency === 'string' ? charge.currency : ''
    const billing = charge.billing_details && typeof charge.billing_details === 'object' ? charge.billing_details as Record<string, unknown> : {}
    return {
      id: charge.id,
      amount,
      amountDecimal: decimalAmount(amount, currency),
      currency: currency.toUpperCase(),
      paidAt: new Date(at).toISOString(),
      customerId: typeof charge.customer === 'string' ? charge.customer : '',
      email: str(billing.email) || str(charge.receipt_email),
      name: str(billing.name),
      description: str(charge.description),
      receiptUrl: str(charge.receipt_url, 500),
      metadata: charge.metadata && typeof charge.metadata === 'object' ? charge.metadata : {},
    }
  })
}

export const stripeEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, _config, cursor): Promise<EventTriggerPollResult> {
    const token = String(ctx.auth.apiKey || '')
    if (!token) throw new EventTriggerPollError('auth', 'Stripe credential has no API key', 401)
    if (cursor === null || cursor === undefined) return { events: [], nextCursor: startWindowCursor() }
    const state = parseWindowCursor(cursor)
    const params = new URLSearchParams({ type: 'charge.succeeded', limit: '100', 'created[gte]': String(Math.floor(state.since / 1000)) })
    const response = await fetchWithoutRedirects(`https://api.stripe.com/v1/events?${params.toString()}`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      signal: ctx.signal ?? AbortSignal.timeout(20_000),
    })
    const body = await readBoundedJson<unknown>(response)
    throwForProviderStatus('Stripe', response, body)
    const events = parseStripeEvents(body, state)
    return { events, nextCursor: events.length > 0 ? events[events.length - 1].cursor : state }
  },
}
