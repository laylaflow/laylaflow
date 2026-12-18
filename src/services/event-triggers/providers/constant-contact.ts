// Constant Contact "new contact" event trigger provider.
//
// GET /v3/contacts?updated_after={time}&limit=500 returns contacts touched since the cursor (a contact created at time T
// is always updated at or after T). The ones whose created_at is at or after the cursor are delivered, oldest first, so
// edits to old contacts never fire.
//
// Baseline (cursor null): cursor at "now", nothing fires, no API call.
// Payload: contact id, email, first and last name, created time, source and the lists the contact joined.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { throwForProviderStatus } from './shared'
import { parseWindowCursor, pickFresh, startWindowCursor, str, toMs, type WindowCursor } from './window-cursor'

/** Contacts created at or after the cursor, oldest first. Exported for tests. */
export function parseConstantContactContacts(body: unknown, cursor: WindowCursor) {
  const rows = body && typeof body === 'object' && Array.isArray((body as { contacts?: unknown }).contacts) ? (body as { contacts: Record<string, unknown>[] }).contacts : []
  return pickFresh(rows, cursor,
    row => toMs(row.created_at),
    row => (typeof row.contact_id === 'string' ? row.contact_id : null),
    row => ({
      id: row.contact_id,
      email: str((row.email_address as { address?: unknown } | undefined)?.address),
      firstName: str(row.first_name), lastName: str(row.last_name),
      source: str(row.create_source), createdAt: str(row.created_at),
      listIds: Array.isArray(row.list_memberships) ? row.list_memberships.filter((id): id is string => typeof id === 'string').slice(0, 50) : [],
    }))
}

export const constantContactEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, _config, cursor): Promise<EventTriggerPollResult> {
    const token = String(ctx.auth.accessToken || '')
    if (!token) throw new EventTriggerPollError('auth', 'Constant Contact credential has no access token', 401)
    if (cursor === null || cursor === undefined) return { events: [], nextCursor: startWindowCursor() }
    const state = parseWindowCursor(cursor)
    const params = new URLSearchParams({ updated_after: new Date(state.since).toISOString(), limit: '500', status: 'all' })
    const response = await fetchWithoutRedirects(`https://api.cc.email/v3/contacts?${params.toString()}`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      signal: ctx.signal ?? AbortSignal.timeout(20_000),
    })
    const body = await readBoundedJson<unknown>(response)
    throwForProviderStatus('Constant Contact', response, body)
    const events = parseConstantContactContacts(body, state)
    return { events, nextCursor: events.length > 0 ? events[events.length - 1].cursor : state }
  },
}
