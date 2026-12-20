// Brevo "new contact" event trigger provider.
//
// GET /v3/contacts?createdSince={time}&sort=asc returns contacts created since the cursor, oldest first.
//
// Baseline (cursor null): cursor at "now", nothing fires, no API call.
// Payload: contact id, email, first and last name, list ids, created time, and the contact's attributes.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { throwForProviderStatus } from './shared'
import { parseWindowCursor, pickFresh, startWindowCursor, str, toMs, type WindowCursor } from './window-cursor'

export function parseBrevoContacts(body: unknown, cursor: WindowCursor) {
  const rows = body && typeof body === 'object' && Array.isArray((body as { contacts?: unknown }).contacts) ? (body as { contacts: Record<string, unknown>[] }).contacts : []
  return pickFresh(rows, cursor,
    row => toMs(row.createdAt),
    row => (typeof row.id === 'number' || typeof row.id === 'string' ? String(row.id) : null),
    row => {
      const attributes = row.attributes && typeof row.attributes === 'object' ? row.attributes as Record<string, unknown> : {}
      return {
        id: String(row.id), email: str(row.email),
        firstName: str(attributes.FIRSTNAME), lastName: str(attributes.LASTNAME),
        listIds: Array.isArray(row.listIds) ? row.listIds.filter((id): id is number => typeof id === 'number').slice(0, 100) : [],
        createdAt: str(row.createdAt), attributes,
      }
    })
}

export const brevoEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, _config, cursor): Promise<EventTriggerPollResult> {
    const apiKey = String(ctx.auth.apiKey || '')
    if (!apiKey) throw new EventTriggerPollError('auth', 'Brevo credential has no API key', 401)
    if (cursor === null || cursor === undefined) return { events: [], nextCursor: startWindowCursor() }
    const state = parseWindowCursor(cursor)
    const params = new URLSearchParams({ limit: '100', offset: '0', sort: 'asc', createdSince: new Date(state.since).toISOString() })
    const response = await fetchWithoutRedirects(`https://api.brevo.com/v3/contacts?${params.toString()}`, {
      method: 'GET',
      headers: { 'api-key': apiKey, Accept: 'application/json' },
      signal: ctx.signal ?? AbortSignal.timeout(20_000),
    })
    const body = await readBoundedJson<unknown>(response)
    throwForProviderStatus('Brevo', response, body)
    const events = parseBrevoContacts(body, state)
    return { events, nextCursor: events.length > 0 ? events[events.length - 1].cursor : state }
  },
}
