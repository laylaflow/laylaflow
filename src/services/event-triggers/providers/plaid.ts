// Plaid "new transaction" event trigger provider.
//
// GET /transactions/get returns transactions for a Plaid item's access
// token in a date range. We use the transaction id (string, sortable
// lexicographically) as the cursor. Plaid transactions can be paginated.
//
// Baseline (cursor null): cursor at "now", nothing fires, no API call — a
// new trigger never replays recent transactions.
//
// Payload: transaction id, account id, amount, date, name, merchant name,
// category. Never carries the Plaid client_id, secret, or access_token.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { EVENT_TRIGGER_MAX_EVENTS_PER_POLL } from '../helpers'
import { throwForProviderStatus } from './shared'

const PLAID_PROD = 'https://production.plaid.com'
const PLAID_DEV = 'https://development.plaid.com'
const PLAID_SAND = 'https://sandbox.plaid.com'

function plaidBase(ctx: { auth: Record<string, unknown> }): string {
  const env = String((ctx.auth as Record<string, unknown>).environment || (ctx.auth as Record<string, unknown>).sandbox || 'production')
  if (env === 'sandbox') return PLAID_SAND
  if (env === 'development') return PLAID_DEV
  return PLAID_PROD
}

export interface PlaidTriggerConfig {
  /** Required: the Plaid item's access token. */
  accessToken: string
  /** Optional: filter to a single account_id. */
  accountId?: string
  /** Optional: start date (default 30 days ago). */
  startDate?: string
  /** Optional: end date (default today). */
  endDate?: string
}

export interface PlaidCursor {
  lastId: string
}

/** Parse a Plaid transactions/get response against the cursor. Exported for tests. */
export function parsePlaidTransactionsResponse(
  body: unknown,
  cursor: PlaidCursor,
): { events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] } {
  const transactions = (body && typeof body === 'object' ? (body as Record<string, unknown>).transactions : null) as Record<string, unknown>[] | null
  if (!Array.isArray(transactions)) return { events: [] }
  const seen = new Set<string>([cursor.lastId])
  const candidates: { id: string; transaction: Record<string, unknown> }[] = []
  for (const raw of transactions) {
    if (!raw || typeof raw !== 'object') continue
    const transaction = raw as Record<string, unknown>
    const id = typeof transaction.transaction_id === 'string' ? transaction.transaction_id : ''
    if (!id || seen.has(id)) continue
    if (cursor.lastId && id === cursor.lastId) continue
    candidates.push({ id, transaction })
  }
  // Oldest first by date (Plaid returns newest-first by date desc).
  candidates.reverse()
  const batch = candidates.slice(0, EVENT_TRIGGER_MAX_EVENTS_PER_POLL)
  const events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] = []
  for (const candidate of batch) {
    const transaction = candidate.transaction
    events.push({
      id: candidate.id,
      payload: {
        id: candidate.id,
        accountId: typeof transaction.account_id === 'string' ? transaction.account_id : '',
        amount: typeof transaction.amount === 'number' ? transaction.amount : null,
        date: typeof transaction.date === 'string' ? transaction.date : '',
        name: typeof transaction.name === 'string' ? transaction.name : '',
        merchantName: typeof transaction.merchant_name === 'string' ? transaction.merchant_name : '',
        currencyCode: typeof transaction.iso_currency_code === 'string' ? transaction.iso_currency_code : (typeof transaction.unofficial_currency_code === 'string' ? transaction.unofficial_currency_code : ''),
        category: Array.isArray(transaction.category) ? (transaction.category as unknown[]).filter((c): c is string => typeof c === 'string') : [],
        pending: Boolean(transaction.pending),
      },
      cursor: { lastId: candidate.id },
    })
  }
  return { events }
}

export const plaidEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, config, cursor): Promise<EventTriggerPollResult> {
    const clientId = String(ctx.auth.clientId || ctx.auth.client_id || (ctx.auth as Record<string, unknown>).plaid_client_id || '')
    const secret = String(ctx.auth.clientSecret || ctx.auth.client_secret || (ctx.auth as Record<string, unknown>).plaid_secret || '')
    if (!clientId || !secret) throw new EventTriggerPollError('auth', 'Plaid client_id and secret are required (set as clientId and clientSecret on the credential)', 401)
    const accessToken = typeof config.accessToken === 'string' ? config.accessToken.trim() : ''
    if (!accessToken) throw new EventTriggerPollError('permanent', 'Plaid trigger needs an accessToken (the Plaid item\'s access token)')

    // Baseline: cursor at "now", nothing fires, nothing is fetched.
    if (cursor === null || cursor === undefined) {
      return { events: [], nextCursor: { lastId: '' } }
    }

    const parsed = typeof cursor === 'object' && cursor !== null ? (cursor as { lastId?: unknown }) : {}
    const lastId = typeof parsed.lastId === 'string' ? parsed.lastId : ''

    const startDate = typeof config.startDate === 'string' && config.startDate.trim() ? config.startDate : new Date(Date.now() - 30 * 24 * 3600 * 1000).toISOString().slice(0, 10)
    const endDate = typeof config.endDate === 'string' && config.endDate.trim() ? config.endDate : new Date().toISOString().slice(0, 10)
    const requestBody: Record<string, unknown> = {
      client_id: clientId,
      secret,
      access_token: accessToken,
      start_date: startDate,
      end_date: endDate,
      count: EVENT_TRIGGER_MAX_EVENTS_PER_POLL * 2,
    }
    if (typeof config.accountId === 'string' && config.accountId.trim()) requestBody.account_ids = [config.accountId.trim()]

    const response = await fetchWithoutRedirects(`${plaidBase(ctx)}/transactions/get`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(requestBody),
      signal: ctx.signal ?? AbortSignal.timeout(20_000),
    })
    const body = await readBoundedJson<unknown>(response)
    throwForProviderStatus('Plaid', response, body)
    const { events } = parsePlaidTransactionsResponse(body, { lastId })
    const nextCursor = events.length > 0 ? events[events.length - 1].cursor : { lastId }
    return { events, nextCursor }
  },
}
