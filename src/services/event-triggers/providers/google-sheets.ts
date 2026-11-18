// Google Sheets "new row" event trigger provider.
//
// Reads the configured range once per poll and counts data rows. The cursor is
// { rowsSeen } — the number of data rows already delivered (header excluded
// when the node says the sheet has one). Rows beyond rowsSeen are new; at most
// 25 (the framework cap) are delivered per poll, oldest first, one cursor
// write per delivered event.
//
// A shrinking sheet (rows deleted) resets the cursor safely: nothing fires, a
// notice is returned for the worker to log, and the next poll re-baselines on
// the smaller sheet.
//
// Payloads carry the row number and the raw cell values as the Sheets API
// returns them (strings) — no credentials, no auth material.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { EVENT_TRIGGER_MAX_EVENTS_PER_POLL } from '../helpers'

const SHEETS_BASE = 'https://sheets.googleapis.com/v4/spreadsheets'
export const SHEETS_RANGE_DEFAULT = 'A1:Z1000'

export interface SheetsTriggerConfig {
  spreadsheetId: string
  range?: string
  headerRow?: boolean
}

export interface SheetsCursor {
  rowsSeen: number
}

/** Parse a values response against the cursor. Exported for fixture tests — no network here. */
export function parseSheetsValuesResponse(
  body: unknown,
  cursor: SheetsCursor,
  headerRow: boolean,
): { events: { id: string; payload: Record<string, unknown>; cursor: unknown }[]; nextCursor: SheetsCursor; notice?: string } {
  const values = Array.isArray((body as { values?: unknown })?.values) ? (body as { values: unknown[][] }).values : []
  const headerOffset = headerRow ? 1 : 0
  const dataRows = Math.max(0, values.length - headerOffset)

  // Shrinking sheet: never fire on deletion, reset the resume position.
  if (dataRows < cursor.rowsSeen) {
    return {
      events: [],
      nextCursor: { rowsSeen: dataRows },
      notice: `Sheet shrank from ${cursor.rowsSeen} to ${dataRows} data rows; cursor reset, nothing fired.`,
    }
  }

  const firstNew = cursor.rowsSeen
  const batchEnd = Math.min(dataRows, firstNew + EVENT_TRIGGER_MAX_EVENTS_PER_POLL)
  const events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] = []
  for (let index = firstNew; index < batchEnd; index++) {
    const rowNumber = index + headerOffset + 1
    events.push({
      id: `row-${rowNumber}`,
      payload: { rowNumber, values: Array.isArray(values[index + headerOffset]) ? values[index + headerOffset] : [] },
      cursor: { rowsSeen: index + 1 },
    })
  }
  return { events, nextCursor: { rowsSeen: Math.max(cursor.rowsSeen, batchEnd) } }
}

export const googleSheetsEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, config, cursor): Promise<EventTriggerPollResult> {
    const token = ctx.auth.accessToken
    if (!token) throw new EventTriggerPollError('auth', 'Google Sheets credential has no access token', 401)

    const spreadsheetId = typeof config.spreadsheetId === 'string' ? config.spreadsheetId.trim() : ''
    const range = typeof config.range === 'string' && config.range.trim() ? config.range.trim() : SHEETS_RANGE_DEFAULT
    const headerRow = config.headerRow !== false
    if (!/^[A-Za-z0-9_-]{10,}$/.test(spreadsheetId)) {
      throw new EventTriggerPollError('permanent', 'The trigger has no valid Google Sheets spreadsheet id; open the node and set one')
    }

    if (cursor === null || cursor === undefined) {
      // Baseline still reads the sheet once: the cursor is the CURRENT row
      // count, so rows added before the trigger existed never fire.
      const values = await fetchSheetValues(ctx, token, spreadsheetId, range)
      const headerOffset = headerRow ? 1 : 0
      const rowsSeen = Math.max(0, values.length - headerOffset)
      return { events: [], nextCursor: { rowsSeen } }
    }

    const rowsSeen = typeof (cursor as { rowsSeen?: unknown })?.rowsSeen === 'number' && Number.isFinite((cursor as { rowsSeen?: unknown }).rowsSeen as number)
      ? Math.max(0, Math.floor((cursor as { rowsSeen?: unknown }).rowsSeen as number))
      : null
    if (rowsSeen === null) throw new EventTriggerPollError('permanent', 'Stored Sheets cursor is unreadable; re-save the trigger to reset it')

    const values = await fetchSheetValues(ctx, token, spreadsheetId, range)
    const headerOffset = headerRow ? 1 : 0
    const dataRows = Math.max(0, values.length - headerOffset)

    if (dataRows < rowsSeen) {
      return {
        events: [],
        nextCursor: { rowsSeen: dataRows },
        notice: `Sheet shrank from ${rowsSeen} to ${dataRows} data rows; cursor reset, nothing fired.`,
      }
    }

    const batchEnd = Math.min(dataRows, rowsSeen + EVENT_TRIGGER_MAX_EVENTS_PER_POLL)
    const events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] = []
    for (let index = rowsSeen; index < batchEnd; index++) {
      const rowNumber = index + headerOffset + 1
      events.push({
        id: `row-${rowNumber}`,
        payload: { rowNumber, values: Array.isArray(values[index + headerOffset]) ? values[index + headerOffset] : [] },
        cursor: { rowsSeen: index + 1 },
      })
    }
    return { events, nextCursor: { rowsSeen: batchEnd } }
  },
}

async function fetchSheetValues(
  ctx: { signal?: AbortSignal },
  token: string,
  spreadsheetId: string,
  range: string,
): Promise<unknown[][]> {
  const params = new URLSearchParams({ majorDimension: 'ROWS' })
  const response = await fetchWithoutRedirects(`${SHEETS_BASE}/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}?${params.toString()}`, {
    method: 'GET',
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
    signal: ctx.signal ?? AbortSignal.timeout(20_000),
  })
  const body = await readBoundedJson<unknown>(response)
  if (response.status === 401 || response.status === 403) {
    throw new EventTriggerPollError('auth', `Google Sheets rejected the credential (HTTP ${response.status})`, response.status)
  }
  if (response.status === 429) {
    const retryAfter = response.headers.get('retry-after')
    const wait = retryAfter ? ` Retry after ${retryAfter}s.` : ''
    throw new EventTriggerPollError('rate_limited', `Google Sheets rate limited the poll (HTTP 429).${wait}`, 429)
  }
  if (response.status === 404) {
    throw new EventTriggerPollError('permanent', 'Google Sheets could not find the spreadsheet or range (HTTP 404)', 404)
  }
  if (response.status >= 500) {
    throw new EventTriggerPollError('server', `Google Sheets server error (HTTP ${response.status})`, response.status)
  }
  if (!response.ok) {
    throw new EventTriggerPollError('permanent', `Google Sheets read failed (HTTP ${response.status})`, response.status)
  }
  const values = (body as { values?: unknown })?.values
  return Array.isArray(values) ? (values as unknown[][]) : []
}
