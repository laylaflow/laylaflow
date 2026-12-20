// Chargebee "new subscription" event trigger provider.
//
// GET https://{site}.chargebee.com/api/v2/subscriptions?sort_by[asc]=created_at&created_at[after]={unix s}&limit=100
// Config: `site` is the Chargebee site name ("acme" for acme.chargebee.com); when empty it is read from the
// connection's base URL. The API key is the credential's
// username (Basic auth, empty password), as in the Chargebee connector.
//
// Payload: subscription id, status, customer id, email and name, plan or item price id, currency, created time.
// Baseline (cursor null): cursor at "now", nothing fires, no API call.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { throwForProviderStatus } from './shared'
import { parseWindowCursor, pickFresh, startWindowCursor, str, type WindowCursor } from './window-cursor'

const PAGE_SIZE = 100
const MAX_PAGES = 3
export const CHARGEBEE_SITE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9-]{0,62}$/
/** "acme" from a connection base URL such as https://acme.chargebee.com/api/v2, or "" when it is not a Chargebee host. */
export function chargebeeSiteFromBaseUrl(value: unknown): string {
  const match = typeof value === 'string' ? /^https:\/\/([A-Za-z0-9][A-Za-z0-9-]{0,62})\.chargebee\.com(?:[/?#]|$)/i.exec(value.trim()) : null
  return match ? match[1] : ''
}
const record = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' ? value as Record<string, unknown> : {})

/** New subscriptions from a Chargebee list response. Exported for tests. */
export function parseChargebeeSubscriptions(body: unknown, cursor: WindowCursor) {
  const list = record(body).list
  const rows = (Array.isArray(list) ? list : []).map(item => record(item)).filter(item => typeof record(item.subscription).id === 'string')
  return pickFresh(rows, cursor,
    row => { const at = record(row.subscription).created_at; return typeof at === 'number' && Number.isFinite(at) ? at * 1000 : null },
    row => String(record(row.subscription).id),
    row => {
      const subscription = record(row.subscription)
      const customer = record(row.customer)
      const items = Array.isArray(subscription.subscription_items) ? subscription.subscription_items.map(record) : []
      const name = [str(customer.first_name), str(customer.last_name)].filter(Boolean).join(' ')
      return {
        id: subscription.id, status: str(subscription.status), customerId: str(subscription.customer_id), customerEmail: str(customer.email), customerName: name,
        planId: str(subscription.plan_id) || str(items[0]?.item_price_id), currency: str(subscription.currency_code),
        createdAt: new Date((subscription.created_at as number) * 1000).toISOString(),
      }
    })
}

export const chargebeeEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, config, cursor): Promise<EventTriggerPollResult> {
    const key = String(ctx.auth.username || ctx.auth.apiKey || '')
    if (!key) throw new EventTriggerPollError('auth', 'Chargebee credential has no API key', 401)
    const site = (typeof config.site === 'string' && config.site.trim() ? config.site : chargebeeSiteFromBaseUrl((ctx.auth as unknown as Record<string, unknown>).baseUrl)).trim()
    if (!CHARGEBEE_SITE_PATTERN.test(site)) throw new EventTriggerPollError('permanent', 'Chargebee trigger needs your site name, for example "acme" for acme.chargebee.com.')
    if (cursor === null || cursor === undefined) return { events: [], nextCursor: startWindowCursor() }
    const state = parseWindowCursor(cursor)
    const rows: unknown[] = []
    let offset = ''
    for (let page = 0; page < MAX_PAGES; page++) {
      const params = new URLSearchParams({ limit: String(PAGE_SIZE), 'sort_by[asc]': 'created_at', 'created_at[after]': String(Math.max(0, Math.floor(state.since / 1000) - 1)) })
      if (offset) params.set('offset', offset)
      const response = await fetchWithoutRedirects(`https://${site}.chargebee.com/api/v2/subscriptions?${params.toString()}`, {
        method: 'GET',
        headers: { Authorization: `Basic ${Buffer.from(`${key}:`).toString('base64')}`, Accept: 'application/json' },
        signal: ctx.signal ?? AbortSignal.timeout(20_000),
      })
      const body = await readBoundedJson<unknown>(response)
      throwForProviderStatus('Chargebee', response, body)
      if (Array.isArray(record(body).list)) rows.push(...record(body).list as unknown[])
      offset = typeof record(body).next_offset === 'string' ? String(record(body).next_offset) : ''
      if (!offset) break
    }
    const events = parseChargebeeSubscriptions({ list: rows }, state)
    return { events, nextCursor: events.length > 0 ? events[events.length - 1].cursor : state }
  },
}
