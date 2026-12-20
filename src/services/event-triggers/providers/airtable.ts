// Airtable "new record" event trigger provider.
//
// GET /v0/{baseId}/{table}?filterByFormula=IS_AFTER(CREATED_TIME(), '{time}') returns records created after the
// cursor. Airtable cannot sort by creation time, so up to three pages are read and sorted here; the oldest batch is
// delivered first. The cursor is the creation time of the last delivered record.
//
// Baseline (cursor null): cursor at "now", nothing fires, no API call.
// Payload: record id, creation time and the record's fields.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { EVENT_TRIGGER_MAX_EVENTS_PER_POLL } from '../helpers'
import { throwForProviderStatus } from './shared'

const BASE_ID = /^app[A-Za-z0-9]{8,32}$/
const MAX_PAGES = 3

export interface AirtableCursor { createdAfter: string }

export function validateAirtableConfig(config: Record<string, unknown>): string[] {
  const warnings: string[] = []
  const baseId = typeof config.baseId === 'string' ? config.baseId.trim() : ''
  const table = typeof config.table === 'string' ? config.table.trim() : ''
  if (!BASE_ID.test(baseId)) warnings.push('Airtable trigger needs the base ID (it starts with "app").')
  if (!table || table.length > 255 || table.includes('/')) warnings.push('Airtable trigger needs the table name or ID.')
  return warnings
}

/** Records created after the cursor, oldest first. Exported for tests. */
export function parseAirtableRecords(records: unknown[], cursor: AirtableCursor): { id: string; payload: Record<string, unknown>; cursor: unknown }[] {
  return records
    .filter((record): record is Record<string, unknown> => !!record && typeof record === 'object' && typeof (record as { id?: unknown }).id === 'string' && typeof (record as { createdTime?: unknown }).createdTime === 'string')
    .filter(record => (record.createdTime as string) > cursor.createdAfter)
    .sort((a, b) => ((a.createdTime as string) < (b.createdTime as string) ? -1 : (a.createdTime as string) > (b.createdTime as string) ? 1 : 0))
    .slice(0, EVENT_TRIGGER_MAX_EVENTS_PER_POLL)
    .map(record => ({
      id: record.id as string,
      payload: { id: record.id, createdTime: record.createdTime, fields: record.fields && typeof record.fields === 'object' ? record.fields : {} },
      cursor: { createdAfter: record.createdTime as string },
    }))
}

export const airtableEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, config, cursor): Promise<EventTriggerPollResult> {
    const token = String(ctx.auth.apiKey || ctx.auth.accessToken || '')
    if (!token) throw new EventTriggerPollError('auth', 'Airtable credential has no token', 401)
    const problems = validateAirtableConfig(config)
    if (problems.length > 0) throw new EventTriggerPollError('permanent', problems[0])
    const baseId = String(config.baseId).trim()
    const table = String(config.table).trim()

    if (cursor === null || cursor === undefined) return { events: [], nextCursor: { createdAfter: new Date().toISOString() } }

    const parsed = typeof cursor === 'object' && cursor !== null ? (cursor as { createdAfter?: unknown }) : {}
    const state: AirtableCursor = { createdAfter: typeof parsed.createdAfter === 'string' ? parsed.createdAfter : new Date().toISOString() }
    const records: unknown[] = []
    let offset = ''
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const params = new URLSearchParams({ filterByFormula: `IS_AFTER(CREATED_TIME(), '${state.createdAfter}')`, pageSize: '100' })
      if (typeof config.view === 'string' && config.view.trim()) params.set('view', config.view.trim())
      if (offset) params.set('offset', offset)
      const response = await fetchWithoutRedirects(`https://api.airtable.com/v0/${encodeURIComponent(baseId)}/${encodeURIComponent(table)}?${params.toString()}`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        signal: ctx.signal ?? AbortSignal.timeout(20_000),
      })
      const body = await readBoundedJson<unknown>(response)
      throwForProviderStatus('Airtable', response, body, { notFoundIsPermanent: true })
      const batch = body && typeof body === 'object' ? body as { records?: unknown; offset?: unknown } : {}
      if (Array.isArray(batch.records)) records.push(...batch.records)
      if (typeof batch.offset !== 'string' || !batch.offset) break
      offset = batch.offset
    }
    const events = parseAirtableRecords(records, state)
    return { events, nextCursor: events.length > 0 ? events[events.length - 1].cursor : state }
  },
}
