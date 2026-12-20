// HubSpot "new contact" event trigger provider.
//
// POST /crm/v3/objects/contacts/search filtered on createdate >= cursor, sorted oldest first. The search endpoint
// (not the plain list) is used because the list cannot be filtered or sorted by creation time.
//
// Baseline (cursor null): cursor at "now", nothing fires, no API call.
// Payload: contact id, email, first and last name, phone, company, lifecycle stage, created time.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { throwForProviderStatus } from './shared'
import { parseWindowCursor, pickFresh, startWindowCursor, str, toMs, type WindowCursor } from './window-cursor'

const PROPERTIES = ['email', 'firstname', 'lastname', 'phone', 'company', 'lifecyclestage', 'createdate']

/** Contacts created at or after the cursor, oldest first. Exported for tests. */
export function parseHubspotContacts(body: unknown, cursor: WindowCursor) {
  const rows = body && typeof body === 'object' && Array.isArray((body as { results?: unknown }).results) ? (body as { results: Record<string, unknown>[] }).results : []
  return pickFresh(rows, cursor,
    row => toMs((row.properties as Record<string, unknown> | undefined)?.createdate) ?? toMs(row.createdAt),
    row => (typeof row.id === 'string' ? row.id : null),
    row => {
      const props = (row.properties && typeof row.properties === 'object' ? row.properties : {}) as Record<string, unknown>
      return {
        id: row.id,
        email: str(props.email), firstName: str(props.firstname), lastName: str(props.lastname),
        phone: str(props.phone), company: str(props.company), lifecycleStage: str(props.lifecyclestage),
        createdAt: str(props.createdate) || str(row.createdAt),
      }
    })
}

export const hubspotEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, _config, cursor): Promise<EventTriggerPollResult> {
    const token = String(ctx.auth.accessToken || ctx.auth.apiKey || '')
    if (!token) throw new EventTriggerPollError('auth', 'HubSpot credential has no access token', 401)
    if (cursor === null || cursor === undefined) return { events: [], nextCursor: startWindowCursor() }
    const state = parseWindowCursor(cursor)
    const response = await fetchWithoutRedirects('https://api.hubapi.com/crm/v3/objects/contacts/search', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        filterGroups: [{ filters: [{ propertyName: 'createdate', operator: 'GTE', value: String(state.since) }] }],
        sorts: [{ propertyName: 'createdate', direction: 'ASCENDING' }],
        properties: PROPERTIES,
        limit: 100,
      }),
      signal: ctx.signal ?? AbortSignal.timeout(20_000),
    })
    const body = await readBoundedJson<unknown>(response)
    throwForProviderStatus('HubSpot', response, body)
    const events = parseHubspotContacts(body, state)
    return { events, nextCursor: events.length > 0 ? events[events.length - 1].cursor : state }
  },
}
