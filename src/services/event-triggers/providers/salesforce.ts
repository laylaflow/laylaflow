// Salesforce "new lead" event trigger provider.
//
// GET {customer org}/services/data/v59.0/query?q=SELECT ... FROM Lead WHERE CreatedDate >= {cursor}
// ORDER BY CreatedDate ASC LIMIT 200. Oldest first from the cursor, so a large burst of new leads is drained over
// several polls and none are skipped.
//
// The org URL is the customer's own `instance_url`, saved on the credential when they connected Salesforce. The poller
// has no environment, so a credential without one (or with a non-Salesforce host) fails with a "reconnect" message
// instead of sending the access token somewhere unexpected.
//
// Baseline (cursor null): cursor at "now", nothing fires, no API call.
// Payload: lead id, name, email, phone, company, source, status and created time.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { salesforceCredentialInstanceUrl } from '@/services/connectors/salesforce'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { throwForProviderStatus } from './shared'
import { parseWindowCursor, pickFresh, startWindowCursor, str, toMs, type WindowCursor } from './window-cursor'

/** Salesforce writes offsets as "+0000", which not every JavaScript engine reads; make it "+00:00". */
export const salesforceTime = (value: unknown): number | null =>
  toMs(typeof value === 'string' ? value.replace(/([+-]\d{2})(\d{2})$/, '$1:$2') : value)

/** SOQL date-time literal: no quotes, no milliseconds. */
export const soqlDateTime = (ms: number): string => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z')

/** Leads created at or after the cursor, oldest first. Exported for tests. */
export function parseSalesforceLeads(body: unknown, cursor: WindowCursor) {
  const rows = body && typeof body === 'object' && Array.isArray((body as { records?: unknown }).records) ? (body as { records: Record<string, unknown>[] }).records : []
  return pickFresh(rows, cursor,
    row => salesforceTime(row.CreatedDate),
    row => (typeof row.Id === 'string' && row.Id ? row.Id : null),
    row => ({
      id: row.Id, firstName: str(row.FirstName), lastName: str(row.LastName), email: str(row.Email), phone: str(row.Phone),
      company: str(row.Company), leadSource: str(row.LeadSource), status: str(row.Status), createdAt: str(row.CreatedDate),
    }))
}

export const salesforceEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, _config, cursor): Promise<EventTriggerPollResult> {
    const token = String(ctx.auth.accessToken || '')
    if (!token) throw new EventTriggerPollError('auth', 'Salesforce credential has no access token', 401)
    const instanceUrl = salesforceCredentialInstanceUrl(ctx)
    if (!instanceUrl) throw new EventTriggerPollError('permanent', 'Salesforce credential has no valid org URL. Reconnect Salesforce, then re-save this node.')
    if (cursor === null || cursor === undefined) return { events: [], nextCursor: startWindowCursor() }
    const state = parseWindowCursor(cursor)
    const soql = `SELECT Id, FirstName, LastName, Email, Phone, Company, LeadSource, Status, CreatedDate FROM Lead WHERE CreatedDate >= ${soqlDateTime(Math.max(0, state.since - 1000))} ORDER BY CreatedDate ASC LIMIT 200`
    const response = await fetchWithoutRedirects(`${instanceUrl}/services/data/v59.0/query?q=${encodeURIComponent(soql)}`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      signal: ctx.signal ?? AbortSignal.timeout(20_000),
    })
    const body = await readBoundedJson<unknown>(response)
    // Salesforce reports an exhausted daily API allowance as a 403 REQUEST_LIMIT_EXCEEDED, not a bad credential.
    if (response.status === 403 && JSON.stringify(body ?? '').includes('REQUEST_LIMIT_EXCEEDED')) {
      throw new EventTriggerPollError('rate_limited', 'Salesforce API request limit reached (HTTP 403)', 403)
    }
    throwForProviderStatus('Salesforce', response, body)
    const events = parseSalesforceLeads(body, state)
    return { events, nextCursor: events.length > 0 ? events[events.length - 1].cursor : state }
  },
}
