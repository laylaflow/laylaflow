// Wufoo "new entry" event trigger provider.
//
// GET https://{subdomain}.wufoo.com/api/v3/forms/{formHash}/entries.json?Filter1=EntryId Is_greater_than {last}&sort=EntryId&sortDirection=ASC&pageSize=100
// Config: `formHash` (the form's identifier in its API settings) and `subdomain` (the account name; falls back to the
// credential's subdomain). Wufoo entry ids only ever go up, so the cursor is the highest delivered entry id; this
// avoids Wufoo's date filters, which use the account's own time zone.
//
// Auth: HTTP Basic with the API key as the user name and any password (Wufoo's documented scheme).
// Payload: entryId, dateCreated, createdBy, and `fields` as { FieldN: value } for every non-empty field.
// Baseline (cursor null): reads the newest entry id and fires nothing.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { EVENT_TRIGGER_MAX_EVENTS_PER_POLL } from '../helpers'
import { throwForProviderStatus } from './shared'
import { str } from './window-cursor'

export const WUFOO_SUBDOMAIN_PATTERN = /^[A-Za-z0-9][A-Za-z0-9-]{0,62}$/
export const WUFOO_FORM_PATTERN = /^[A-Za-z0-9_-]{3,60}$/
const record = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' ? value as Record<string, unknown> : {})

export interface WufooCursor { lastId: number }
export function parseWufooCursor(raw: unknown): WufooCursor | null {
  const id = record(raw).lastId
  return typeof id === 'number' && Number.isFinite(id) && id >= 0 ? { lastId: id } : null
}

/** Entries above the cursor id, oldest first, one poll's batch. Exported for tests. */
export function parseWufooEntries(body: unknown, cursor: WufooCursor) {
  const list = record(body).Entries
  const entries = (Array.isArray(list) ? list : []).map(record)
    .map(entry => ({ entry, id: Number(entry.EntryId) }))
    .filter(item => Number.isInteger(item.id) && item.id > cursor.lastId)
    .sort((a, b) => a.id - b.id)
    .slice(0, EVENT_TRIGGER_MAX_EVENTS_PER_POLL)
  return entries.map(({ entry, id }) => {
    const fields: Record<string, string> = {}
    for (const [key, value] of Object.entries(entry)) if (/^Field\d+$/.test(key) && typeof value === 'string' && value.trim()) fields[key] = value
    return { id: String(id), payload: { entryId: id, dateCreated: str(entry.DateCreated), createdBy: str(entry.CreatedBy), fields }, cursor: { lastId: id } as WufooCursor }
  })
}

export const wufooEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, config, cursor): Promise<EventTriggerPollResult> {
    const auth = ctx.auth as unknown as Record<string, unknown>
    const key = String(auth.apiKey || '')
    if (!key) throw new EventTriggerPollError('auth', 'Wufoo credential has no API key', 401)
    const subdomain = (typeof config.subdomain === 'string' && config.subdomain.trim() ? config.subdomain : String(auth.subdomain || '')).trim()
    if (!WUFOO_SUBDOMAIN_PATTERN.test(subdomain)) throw new EventTriggerPollError('permanent', 'Wufoo trigger needs your account subdomain, for example "acme" for acme.wufoo.com.')
    const formHash = typeof config.formHash === 'string' ? config.formHash.trim() : ''
    if (!WUFOO_FORM_PATTERN.test(formHash)) throw new EventTriggerPollError('permanent', 'Wufoo trigger needs a formHash (the form identifier from its API information page).')
    const state = cursor === null || cursor === undefined ? null : parseWufooCursor(cursor)

    const params = state
      ? new URLSearchParams({ Filter1: `EntryId Is_greater_than ${state.lastId}`, sort: 'EntryId', sortDirection: 'ASC', pageSize: '100' })
      : new URLSearchParams({ sort: 'EntryId', sortDirection: 'DESC', pageSize: '1' })
    const response = await fetchWithoutRedirects(`https://${subdomain}.wufoo.com/api/v3/forms/${encodeURIComponent(formHash)}/entries.json?${params.toString()}`, {
      method: 'GET',
      headers: { Authorization: `Basic ${Buffer.from(`${key}:footastic`).toString('base64')}`, Accept: 'application/json' },
      signal: ctx.signal ?? AbortSignal.timeout(20_000),
    })
    const body = await readBoundedJson<unknown>(response)
    if (response.status === 404) throw new EventTriggerPollError('permanent', 'Wufoo form not found. Check the subdomain and formHash.', 404)
    throwForProviderStatus('Wufoo', response, body)
    if (!state) {
      const newest = parseWufooEntries(body, { lastId: -1 }).at(-1)
      return { events: [], nextCursor: { lastId: newest ? Number(newest.id) : 0 } }
    }
    const events = parseWufooEntries(body, state)
    return { events, nextCursor: events.length > 0 ? events[events.length - 1].cursor : state }
  },
}
