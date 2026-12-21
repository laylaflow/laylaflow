// QuickBooks Online "new invoice" event trigger provider.
//
// GET https://quickbooks.api.intuit.com (or the sandbox address when the credential says so)/v3/company/{realmId}/query?query=
//   select * from Invoice where MetaData.CreateTime >= '{cursor}' order by MetaData.CreateTime asc maxresults 100
// Oldest first from the cursor, so a large burst of new invoices is drained over several polls and none are skipped.
// Only invoices CREATED after the cursor are delivered; editing an old invoice never fires the trigger.
//
// The access token is minted by the poller from the customer's own app credentials (see ../self-managed-token.ts);
// this provider only sees the finished token. The company id (`realmId`) comes from the credential.
//
// Baseline (cursor null): cursor at "now", nothing fires, no API call.
// Payload: invoice id, number, customer id and name, billing email, dates, total, balance, currency and created time.

import { quickbooksApiBase } from '@/services/connectors/quickbooks'
import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { throwForProviderStatus } from './shared'
import { parseWindowCursor, pickFresh, startWindowCursor, str, toMs, type WindowCursor } from './window-cursor'

/** QuickBooks date-time literal, quoted by the caller: "2026-12-19T08:00:00+00:00". */
export const quickBooksDateTime = (ms: number): string => new Date(ms).toISOString().replace(/\.\d{3}Z$/, '+00:00')

const record = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' ? value as Record<string, unknown> : {})
const amount = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null)

/** Invoices created at or after the cursor, oldest first. Exported for tests. */
export function parseQuickBooksInvoices(body: unknown, cursor: WindowCursor) {
  const list = record(record(body).QueryResponse).Invoice
  const rows = Array.isArray(list) ? list as Record<string, unknown>[] : []
  return pickFresh(rows, cursor,
    row => toMs(record(row.MetaData).CreateTime),
    row => (typeof row.Id === 'string' && row.Id ? row.Id : null),
    row => {
      const customer = record(row.CustomerRef)
      return {
        id: row.Id, number: str(row.DocNumber), customerId: str(customer.value), customerName: str(customer.name),
        email: str(record(row.BillEmail).Address), invoiceDate: str(row.TxnDate), dueDate: str(row.DueDate),
        total: amount(row.TotalAmt), balance: amount(row.Balance), currency: str(record(row.CurrencyRef).value),
        createdAt: str(record(row.MetaData).CreateTime),
      }
    })
}

export const quickbooksEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, _config, cursor): Promise<EventTriggerPollResult> {
    const token = String(ctx.auth.accessToken || '')
    if (!token) throw new EventTriggerPollError('auth', 'QuickBooks credential has no access token', 401)
    const auth = ctx.auth as unknown as Record<string, unknown>
    const realmId = String(auth.realmId || auth.realm_id || '').trim()
    if (!realmId) throw new EventTriggerPollError('permanent', 'QuickBooks credential has no company id (realm id). Add it to the credential, then re-save this node.')
    if (cursor === null || cursor === undefined) return { events: [], nextCursor: startWindowCursor() }
    const state = parseWindowCursor(cursor)
    const query = `select * from Invoice where MetaData.CreateTime >= '${quickBooksDateTime(Math.max(0, state.since - 1000))}' order by MetaData.CreateTime asc maxresults 100`
    const response = await fetchWithoutRedirects(`${quickbooksApiBase(ctx)}/v3/company/${encodeURIComponent(realmId)}/query?query=${encodeURIComponent(query)}`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      signal: ctx.signal ?? AbortSignal.timeout(20_000),
    })
    const body = await readBoundedJson<unknown>(response)
    throwForProviderStatus('QuickBooks', response, body)
    const events = parseQuickBooksInvoices(body, state)
    return { events, nextCursor: events.length > 0 ? events[events.length - 1].cursor : state }
  },
}
