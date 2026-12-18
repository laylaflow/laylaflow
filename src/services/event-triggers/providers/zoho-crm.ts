// Zoho CRM "new lead" event trigger provider.
//
// GET {region API}/crm/v2/Leads?sort_by=Created_Time&sort_order=desc lists the newest leads first; the ones created at or
// after the cursor are delivered oldest first. Zoho answers an empty module with 204 and no body, which is "no leads".
// The data centre comes from the credential's region (com, eu, in, au, sa), the same as the Zoho CRM connector.
//
// Baseline (cursor null): cursor at "now", nothing fires, no API call.
// Payload: lead id, name, email, phone, company, source, status, owner and created time.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { throwForProviderStatus } from './shared'
import { parseWindowCursor, pickFresh, startWindowCursor, str, toMs, type WindowCursor } from './window-cursor'

const BASES: Record<string, string> = {
  com: 'https://www.zohoapis.com', eu: 'https://www.zohoapis.eu', in: 'https://www.zohoapis.in',
  au: 'https://www.zohoapis.com.au', sa: 'https://www.zohoapis.sa',
}

export function zohoApiBase(auth: Record<string, unknown>): string {
  const region = String(auth.region || auth.dc || 'com')
  return BASES[region] ?? BASES.com
}

/** Leads created at or after the cursor, oldest first. Exported for tests. */
export function parseZohoLeads(body: unknown, cursor: WindowCursor) {
  const rows = body && typeof body === 'object' && Array.isArray((body as { data?: unknown }).data) ? (body as { data: Record<string, unknown>[] }).data : []
  return pickFresh(rows, cursor,
    row => toMs(row.Created_Time),
    row => (typeof row.id === 'string' ? row.id : null),
    row => ({
      id: row.id,
      firstName: str(row.First_Name), lastName: str(row.Last_Name), email: str(row.Email), phone: str(row.Phone),
      company: str(row.Company), source: str(row.Lead_Source), status: str(row.Lead_Status),
      owner: str((row.Owner as { name?: unknown } | undefined)?.name),
      createdAt: str(row.Created_Time),
    }))
}

export const zohoCrmEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, _config, cursor): Promise<EventTriggerPollResult> {
    const token = String(ctx.auth.accessToken || '')
    if (!token) throw new EventTriggerPollError('auth', 'Zoho CRM credential has no access token', 401)
    if (cursor === null || cursor === undefined) return { events: [], nextCursor: startWindowCursor() }
    const state = parseWindowCursor(cursor)
    const url = `${zohoApiBase(ctx.auth as Record<string, unknown>)}/crm/v2/Leads?sort_by=Created_Time&sort_order=desc&per_page=100`
    const response = await fetchWithoutRedirects(url, {
      method: 'GET',
      headers: { Authorization: `Zoho-oauthtoken ${token}`, Accept: 'application/json' },
      signal: ctx.signal ?? AbortSignal.timeout(20_000),
    })
    if (response.status === 204) return { events: [], nextCursor: state }
    const body = await readBoundedJson<unknown>(response)
    throwForProviderStatus('Zoho CRM', response, body)
    const events = parseZohoLeads(body, state)
    return { events, nextCursor: events.length > 0 ? events[events.length - 1].cursor : state }
  },
}
