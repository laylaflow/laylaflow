// Smartsheet "new row" event trigger provider.
//
// GET /2.0/sheets/{sheet_id}/rows?pageSize=N&page=1 returns rows newest-
// first (Smartsheet's default sort is by row number desc). We use the row
// id (numeric, sortable) as the cursor. The sheet_id comes from the
// trigger config.
//
// Baseline (cursor null): cursor at "now", nothing fires, no API call — a
// new trigger never replays the sheet's existing rows.
//
// Payload: row id, row number, created at, modified at, columns snapshot.
// Never carries the Smartsheet access token.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { EVENT_TRIGGER_MAX_EVENTS_PER_POLL } from '../helpers'
import { selectEventsAfterCursor, throwForProviderStatus } from './shared'

const SMARTSHEET_BASE = 'https://api.smartsheet.com/2.0'

export interface SmartsheetTriggerConfig {
  sheetId: string
}

export interface SmartsheetCursor {
  lastId: string
}

/** Parse a Smartsheet rows-list response against the cursor. Exported for tests. */
export function parseSmartsheetRowsResponse(
  body: unknown,
  cursor: SmartsheetCursor,
  limit = EVENT_TRIGGER_MAX_EVENTS_PER_POLL,
): { events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] } {
  const data = (body && typeof body === 'object' ? (body as Record<string, unknown>).data : null) as Record<string, unknown>[] | null
  if (!Array.isArray(data)) return { events: [] }
  const seen = new Set<string>()
  const candidates: { id: string; numericId: number; row: Record<string, unknown> }[] = []
  for (const raw of data) {
    if (!raw || typeof raw !== 'object') continue
    const row = raw as Record<string, unknown>
    const id = typeof row.id === 'number' ? String(row.id) : (typeof row.id === 'string' && /^\d+$/.test(row.id) ? row.id : '')
    if (!id || seen.has(id)) continue
    const numericId = Number(id)
    if (!Number.isFinite(numericId)) continue
    seen.add(id)

    candidates.push({ id, numericId, row })
  }
  // Oldest first.
  candidates.sort((a, b) => a.numericId - b.numericId)
  const batch = selectEventsAfterCursor(candidates, cursor.lastId, limit)
  const events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] = []
  for (const candidate of batch) {
    const row = candidate.row
    const cells = Array.isArray(row.cells) ? (row.cells as Record<string, unknown>[]).map(c => ({
      columnId: typeof c.columnId === 'number' ? c.columnId : null,
      value: c.value ?? null,
    })) : []
    events.push({
      id: candidate.id,
      payload: {
        id: candidate.id,
        rowNumber: typeof row.rowNumber === 'number' ? row.rowNumber : null,
        createdAt: typeof row.createdAt === 'string' ? row.createdAt : '',
        modifiedAt: typeof row.modifiedAt === 'string' ? row.modifiedAt : '',
        cells,
      },
      cursor: { lastId: candidate.id },
    })
  }
  return { events }
}

export const smartsheetEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, config, cursor): Promise<EventTriggerPollResult> {
    const token = String(ctx.auth.apiKey || ctx.auth.accessToken || '')
    if (!token) throw new EventTriggerPollError('auth', 'Smartsheet credential has no access token', 401)

    const sheetId = typeof config.sheetId === 'string' ? config.sheetId.trim() : ''
    if (!sheetId) throw new EventTriggerPollError('permanent', 'Smartsheet trigger needs a sheetId')

    const baseline = cursor === null || cursor === undefined

    const parsed = typeof cursor === 'object' && cursor !== null ? (cursor as { lastId?: unknown }) : {}
    const lastId = typeof parsed.lastId === 'string' ? parsed.lastId : ''

    const response = await fetchWithoutRedirects(`${SMARTSHEET_BASE}/sheets/${encodeURIComponent(sheetId)}/rows?pageSize=${EVENT_TRIGGER_MAX_EVENTS_PER_POLL * 2}&page=1`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      signal: ctx.signal ?? AbortSignal.timeout(20_000),
    })
    const body = await readBoundedJson<unknown>(response)
    throwForProviderStatus('Smartsheet', response, body, { notFoundIsPermanent: true })
    const { events } = parseSmartsheetRowsResponse(body, { lastId }, baseline ? Number.POSITIVE_INFINITY : undefined)
    if (baseline) {
      return { events: [], nextCursor: events.length > 0 ? events[events.length - 1].cursor : { lastId } }
    }
    const nextCursor = events.length > 0 ? events[events.length - 1].cursor : { lastId }
    return { events, nextCursor }
  },
}
