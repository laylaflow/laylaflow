// ActiveCampaign "new contact" event trigger provider.
//
// GET /api/3/contacts?orders[cdate]=DESC&limit=100 returns the newest contacts. Contact ids only grow, so the highest
// id seen is the cursor; the batch is sorted oldest first.
//
// Baseline (cursor null): one request for the newest contact, so the cursor starts at its id and a new trigger never
// replays existing contacts. Payload: contact id, email, name, phone, created time. Never carries the API key.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { vendorSubdomain } from '@/services/connectors/host-safety'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { EVENT_TRIGGER_MAX_EVENTS_PER_POLL } from '../helpers'
import { throwForProviderStatus } from './shared'

export interface ActiveCampaignCursor { lastId: number }

/** Contacts above the cursor, oldest first. Exported for tests. */
export function parseActiveCampaignContacts(body: unknown, cursor: ActiveCampaignCursor): { id: string; payload: Record<string, unknown>; cursor: unknown }[] {
  const rows = body && typeof body === 'object' && Array.isArray((body as { contacts?: unknown }).contacts) ? (body as { contacts: Record<string, unknown>[] }).contacts : []
  return rows
    .map(contact => ({ contact, id: Number(contact?.id) }))
    .filter(({ id }) => Number.isSafeInteger(id) && id > cursor.lastId)
    .sort((a, b) => a.id - b.id)
    .slice(0, EVENT_TRIGGER_MAX_EVENTS_PER_POLL)
    .map(({ contact, id }) => ({
      id: String(id),
      payload: {
        id: String(id),
        email: typeof contact.email === 'string' ? contact.email : '',
        firstName: typeof contact.firstName === 'string' ? contact.firstName : '',
        lastName: typeof contact.lastName === 'string' ? contact.lastName : '',
        phone: typeof contact.phone === 'string' ? contact.phone : '',
        createdAt: typeof contact.cdate === 'string' ? contact.cdate : '',
      },
      cursor: { lastId: id },
    }))
}

export const activeCampaignEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, _config, cursor): Promise<EventTriggerPollResult> {
    const apiKey = String(ctx.auth.apiKey || '')
    if (!apiKey) throw new EventTriggerPollError('auth', 'ActiveCampaign credential has no API key', 401)
    const auth = ctx.auth as Record<string, unknown>
    const account = vendorSubdomain(auth.account || auth.subdomain || '')
    if (!account) throw new EventTriggerPollError('permanent', 'ActiveCampaign credential needs the account name (account field)')
    const fetchContacts = async (limit: number) => {
      const response = await fetchWithoutRedirects(`https://${account}.api-us1.com/api/3/contacts?orders[cdate]=DESC&limit=${limit}`, {
        method: 'GET',
        headers: { 'Api-Token': apiKey, Accept: 'application/json' },
        signal: ctx.signal ?? AbortSignal.timeout(20_000),
      })
      const body = await readBoundedJson<unknown>(response)
      throwForProviderStatus('ActiveCampaign', response, body)
      return body
    }

    if (cursor === null || cursor === undefined) {
      const top = parseActiveCampaignContacts(await fetchContacts(1), { lastId: 0 })
      return { events: [], nextCursor: { lastId: top.length > 0 ? Number(top[0].id) : 0 } }
    }
    const parsed = typeof cursor === 'object' && cursor !== null ? (cursor as { lastId?: unknown }) : {}
    const state: ActiveCampaignCursor = { lastId: typeof parsed.lastId === 'number' && Number.isSafeInteger(parsed.lastId) ? parsed.lastId : 0 }
    const events = parseActiveCampaignContacts(await fetchContacts(100), state)
    return { events, nextCursor: events.length > 0 ? events[events.length - 1].cursor : state }
  },
}
