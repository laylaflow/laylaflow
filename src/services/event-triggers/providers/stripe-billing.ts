// Stripe Billing "new subscription" event trigger provider.
//
// GET /v1/subscriptions?limit=N returns subscriptions newest-first (Stripe's
// default sort is by created desc). We use the subscription id (string
// `sub_...`) as the cursor — Stripe ids are unique, and the API returns
// newest-first, so we reverse the page to deliver oldest-first and skip the
// id we have already seen.
//
// Baseline (cursor null): cursor at "now", nothing fires, no API call — a
// new trigger never replays the account's existing subscriptions.
//
// Payload: subscription id, customer id, status, plan id, quantity, current
// period start/end, cancel at, created timestamp. Never carries the Stripe
// secret key.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { EVENT_TRIGGER_MAX_EVENTS_PER_POLL } from '../helpers'
import { selectEventsAfterCursor, throwForProviderStatus } from './shared'

const STRIPE_BASE = 'https://api.stripe.com'

export interface StripeBillingCursor {
  lastId: string
}

/** Parse a Stripe subscriptions-list response against the cursor. Exported for tests. */
export function parseStripeBillingSubscriptionsResponse(
  body: unknown,
  cursor: StripeBillingCursor,
  limit = EVENT_TRIGGER_MAX_EVENTS_PER_POLL,
): { events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] } {
  const data = (body && typeof body === 'object' ? (body as Record<string, unknown>).data : null) as Record<string, unknown>[] | null
  if (!Array.isArray(data)) return { events: [] }
  const seen = new Set<string>()
  const candidates: { id: string; sub: Record<string, unknown> }[] = []
  for (const raw of data) {
    if (!raw || typeof raw !== 'object') continue
    const sub = raw as Record<string, unknown>
    const id = typeof sub.id === 'string' ? sub.id : ''
    if (!id || seen.has(id)) continue
    seen.add(id)

    candidates.push({ id, sub })
  }
  // Stripe returns newest-first; reverse to oldest-first.
  candidates.reverse()
  const batch = selectEventsAfterCursor(candidates, cursor.lastId, limit)
  const events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] = []
  for (const candidate of batch) {
    const sub = candidate.sub
    const items = (sub.items && typeof sub.items === 'object' && !Array.isArray(sub.items)) ? (sub.items as Record<string, unknown>) : {}
    const itemsData = items.data && Array.isArray(items.data) ? (items.data as Record<string, unknown>[]) : []
    const firstItem = itemsData.length > 0 ? itemsData[0] : {}
    const price = firstItem && typeof firstItem === 'object' && firstItem.price && typeof firstItem.price === 'object'
      ? (firstItem.price as Record<string, unknown>)
      : {}
    events.push({
      id: candidate.id,
      payload: {
        id: candidate.id,
        customerId: typeof sub.customer === 'string' ? sub.customer : '',
        status: typeof sub.status === 'string' ? sub.status : '',
        priceId: typeof price.id === 'string' ? price.id : '',
        quantity: typeof firstItem.quantity === 'number' ? firstItem.quantity : null,
        currentPeriodStart: typeof sub.current_period_start === 'number' ? sub.current_period_start : null,
        currentPeriodEnd: typeof sub.current_period_end === 'number' ? sub.current_period_end : null,
        cancelAt: typeof sub.cancel_at === 'number' ? sub.cancel_at : null,
        cancelAtPeriodEnd: Boolean(sub.cancel_at_period_end),
        created: typeof sub.created === 'number' ? sub.created : null,
      },
      cursor: { lastId: candidate.id },
    })
  }
  return { events }
}

export const stripeBillingEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, _config, cursor): Promise<EventTriggerPollResult> {
    const token = String(ctx.auth.apiKey || ctx.auth.accessToken || '')
    if (!token) throw new EventTriggerPollError('auth', 'Stripe Billing credential has no secret key', 401)

    const baseline = cursor === null || cursor === undefined

    const parsed = typeof cursor === 'object' && cursor !== null ? (cursor as { lastId?: unknown }) : {}
    const lastId = typeof parsed.lastId === 'string' ? parsed.lastId : ''

    const response = await fetchWithoutRedirects(`${STRIPE_BASE}/v1/subscriptions?limit=${EVENT_TRIGGER_MAX_EVENTS_PER_POLL * 2}`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      signal: ctx.signal ?? AbortSignal.timeout(20_000),
    })
    const body = await readBoundedJson<unknown>(response)
    throwForProviderStatus('Stripe Billing', response, body, { notFoundIsPermanent: true })
    const { events } = parseStripeBillingSubscriptionsResponse(body, { lastId }, baseline ? Number.POSITIVE_INFINITY : undefined)
    if (baseline) {
      return { events: [], nextCursor: events.length > 0 ? events[events.length - 1].cursor : { lastId } }
    }
    const nextCursor = events.length > 0 ? events[events.length - 1].cursor : { lastId }
    return { events, nextCursor }
  },
}
