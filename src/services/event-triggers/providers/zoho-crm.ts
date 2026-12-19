// Zoho CRM "new lead" event trigger provider.
//
// GET {data-centre}/crm/v2/Leads?sort_by=Created_Time&sort_order=desc&per_page=200 returns the 200 newest-created
// leads. Zoho's list endpoint cannot filter on creation time, so the newest page is read and only leads CREATED at or
// after the cursor are delivered. Edits to old leads therefore never fire the trigger.
//
// No If-Modified-Since header is sent on purpose: Zoho answers "nothing changed" with a 304, and the shared HTTP
// client treats every 3xx as a blocked redirect, so a quiet poll would count as a failure and eventually disable the
// trigger.
//
// The data centre (.com, .eu, .in, .com.au, .sa) comes from the credential's `region` field, the same helper the
// Zoho CRM connector uses.
//
// Baseline (cursor null): cursor at "now", nothing fires, no API call.
// Payload: lead id, name, email, phone, company, source, status, owner and created time.
//
// Zoho answers 204 (no content) for a module with no leads at all, which means "no new leads". If more than 200 leads
// are created between two polls (for example a large import), the oldest of that burst are skipped.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { zohoBase } from '@/services/connectors/zoho-crm'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { throwForProviderStatus } from './shared'
import { parseWindowCursor, pickFresh, startWindowCursor, str, toMs, type WindowCursor } from './window-cursor'

const FIELDS = ['First_Name', 'Last_Name', 'Email', 'Phone', 'Company', 'Lead_Source', 'Lead_Status', 'Created_Time', 'Owner']

/** Leads created at or after the cursor, oldest first. Exported for tests. */
export function parseZohoLeads(body: unknown, cursor: WindowCursor) {
  const rows = body && typeof body === 'object' && Array.isArray((body as { data?: unknown }).data) ? (body as { data: Record<string, unknown>[] }).data : []
  return pickFresh(rows, cursor,
    row => toMs(row.Created_Time),
    row => (typeof row.id === 'string' && row.id ? row.id : typeof row.id === 'number' && Number.isFinite(row.id) ? String(row.id) : null),
    row => {
      const owner = row.Owner && typeof row.Owner === 'object' ? row.Owner as Record<string, unknown> : {}
      return {
        id: String(row.id), firstName: str(row.First_Name), lastName: str(row.Last_Name), email: str(row.Email),
        phone: str(row.Phone), company: str(row.Company), leadSource: str(row.Lead_Source), leadStatus: str(row.Lead_Status),
        owner: str(owner.name), createdAt: str(row.Created_Time),
      }
    })
}

export const zohoCrmEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, _config, cursor): Promise<EventTriggerPollResult> {
    const token = String(ctx.auth.accessToken || '')
    if (!token) throw new EventTriggerPollError('auth', 'Zoho CRM credential has no access token', 401)
    if (cursor === null || cursor === undefined) return { events: [], nextCursor: startWindowCursor() }
    const state = parseWindowCursor(cursor)
    const params = new URLSearchParams({ fields: FIELDS.join(','), sort_by: 'Created_Time', sort_order: 'desc', per_page: '200' })
    const response = await fetchWithoutRedirects(`${zohoBase(ctx)}/crm/v2/Leads?${params.toString()}`, {
      method: 'GET',
      headers: { Authorization: `Zoho-oauthtoken ${token}`, Accept: 'application/json' },
      signal: ctx.signal ?? AbortSignal.timeout(20_000),
    })
    // No leads at all: Zoho sends 204 with no body.
    if (response.status === 204) return { events: [], nextCursor: state }
    const body = await readBoundedJson<unknown>(response)
    throwForProviderStatus('Zoho CRM', response, body)
    const events = parseZohoLeads(body, state)
    return { events, nextCursor: events.length > 0 ? events[events.length - 1].cursor : state }
  },
}
