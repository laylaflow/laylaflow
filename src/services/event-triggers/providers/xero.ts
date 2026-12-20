// Xero "new or updated invoice" event trigger provider.
//
// GET https://api.xero.com/api.xro/2.0/Invoices?order=UpdatedDateUTC DESC&page=N&pageSize=100  (header Xero-tenant-id)
//
// Xero invoices carry NO creation timestamp, only `UpdatedDateUTC` (the invoice `Date` is the date the user typed on
// the invoice and can be back-dated). So Xero cannot tell us "this invoice was just created". This trigger therefore
// fires when an invoice is created OR changed (edited, approved, paid, voided), once per change, and says which
// status it is in so a workflow can filter (for example only `AUTHORISED`). The event id is invoice id + change time.
//
// Newest-changed first, paged until a page reaches changes older than the cursor, so a burst bigger than one page is
// still fully read. No If-Modified-Since header is sent: the shared HTTP client treats any 3xx (including 304) as an error.
//
// The access token is minted by the poller from the customer's own app credentials (see ../self-managed-token.ts);
// the tenant id comes from the credential.
//
// Baseline (cursor null): cursor at "now", nothing fires, no API call.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { throwForProviderStatus } from './shared'
import { parseWindowCursor, pickFresh, startWindowCursor, str, type WindowCursor } from './window-cursor'

const PAGE_SIZE = 100
const MAX_PAGES = 5

const record = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' ? value as Record<string, unknown> : {})
const amount = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null)

/** Xero time as epoch ms. Accepts the .NET form "/Date(1518685950940+0000)/" and ISO strings (Xero's ISO strings are UTC without a "Z"). */
export function xeroTime(value: unknown): number | null {
  if (typeof value !== 'string' || !value) return null
  const dotNet = /^\/Date\((-?\d+)(?:[+-]\d{4})?\)\/$/.exec(value)
  if (dotNet) return Number(dotNet[1])
  const iso = /^\d{4}-\d{2}-\d{2}T[\d:.]+$/.test(value) ? `${value}Z` : value
  const parsed = Date.parse(iso)
  return Number.isFinite(parsed) ? parsed : null
}

/** Invoice changes at or after the cursor, oldest first; one event per invoice change. Exported for tests. */
export function parseXeroInvoices(body: unknown, cursor: WindowCursor) {
  const list = record(body).Invoices
  const rows = Array.isArray(list) ? list as Record<string, unknown>[] : []
  return pickFresh(rows, cursor,
    row => xeroTime(row.UpdatedDateUTC),
    row => {
      const at = xeroTime(row.UpdatedDateUTC)
      return typeof row.InvoiceID === 'string' && row.InvoiceID && at !== null ? `${row.InvoiceID}:${at}` : null
    },
    row => {
      const contact = record(row.Contact)
      const at = xeroTime(row.UpdatedDateUTC)
      return {
        id: row.InvoiceID, number: str(row.InvoiceNumber), type: str(row.Type), status: str(row.Status), reference: str(row.Reference),
        contactId: str(contact.ContactID), contactName: str(contact.Name), invoiceDate: str(row.DateString), dueDate: str(row.DueDateString),
        total: amount(row.Total), amountDue: amount(row.AmountDue), amountPaid: amount(row.AmountPaid), currency: str(row.CurrencyCode),
        updatedAt: at === null ? '' : new Date(at).toISOString(),
      }
    })
}

export const xeroEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, _config, cursor): Promise<EventTriggerPollResult> {
    const token = String(ctx.auth.accessToken || '')
    if (!token) throw new EventTriggerPollError('auth', 'Xero credential has no access token', 401)
    const auth = ctx.auth as unknown as Record<string, unknown>
    const tenantId = String(auth.tenantId || auth.tenant_id || '').trim()
    if (!tenantId) throw new EventTriggerPollError('permanent', 'Xero credential has no tenant id. Add it to the credential, then re-save this node.')
    if (cursor === null || cursor === undefined) return { events: [], nextCursor: startWindowCursor() }
    const state = parseWindowCursor(cursor)

    const rows: unknown[] = []
    for (let page = 1; page <= MAX_PAGES; page++) {
      const response = await fetchWithoutRedirects(`https://api.xero.com/api.xro/2.0/Invoices?order=${encodeURIComponent('UpdatedDateUTC DESC')}&page=${page}&pageSize=${PAGE_SIZE}`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}`, 'Xero-tenant-id': tenantId, Accept: 'application/json' },
        signal: ctx.signal ?? AbortSignal.timeout(20_000),
      })
      const body = await readBoundedJson<unknown>(response)
      throwForProviderStatus('Xero', response, body)
      const invoices = record(body).Invoices
      const batch = Array.isArray(invoices) ? invoices : []
      rows.push(...batch)
      // Newest first: once a page contains a change older than the cursor, everything after it is older still.
      const reachedOld = batch.some(row => { const at = xeroTime(record(row).UpdatedDateUTC); return at !== null && at < state.since })
      if (batch.length < PAGE_SIZE || reachedOld) break
    }
    const events = parseXeroInvoices({ Invoices: rows }, state)
    return { events, nextCursor: events.length > 0 ? events[events.length - 1].cursor : state }
  },
}
