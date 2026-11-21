// Coda "new row" event trigger provider.
//
// GET /api/v1/docs/{doc_id}/tables/{table_id}/rows?limit=N&sort=createdTime
// returns rows newest-first (Coda's default sort with descending order).
// We use the row id (string `i-...`) as the cursor — Coda row ids are
// unique; the API returns newest-first so we reverse the page to deliver
// oldest-first and skip the id we have already seen. The doc_id and
// table_id come from the trigger config.
//
// Baseline (cursor null): cursor at "now", nothing fires, no API call — a
// new trigger never replays the table's existing rows.
//
// Payload: row id, name, type, created time, updated time. Never carries
// the Coda API token.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { EVENT_TRIGGER_MAX_EVENTS_PER_POLL } from '../helpers'
import { throwForProviderStatus } from './shared'

const CODA_BASE = 'https://api.coda.com'
const MAX_NAME_CHARS = 200

export interface CodaTriggerConfig {
  docId: string
  tableId: string
}

export interface CodaCursor {
  lastId: string
}

/** Parse a Coda rows-list response against the cursor. Exported for tests. */
export function parseCodaRowsResponse(
  body: unknown,
  cursor: CodaCursor,
): { events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] } {
  const data = (body && typeof body === 'object' ? (body as Record<string, unknown>).items : null) as Record<string, unknown>[] | null
  if (!Array.isArray(data)) return { events: [] }
  const seen = new Set<string>([cursor.lastId])
  const candidates: { id: string; row: Record<string, unknown> }[] = []
  for (const raw of data) {
    if (!raw || typeof raw !== 'object') continue
    const row = raw as Record<string, unknown>
    const id = typeof row.id === 'string' ? row.id : ''
    if (!id || seen.has(id)) continue
    if (cursor.lastId && id === cursor.lastId) continue
    candidates.push({ id, row })
  }
  // Coda returns newest-first; reverse to oldest-first.
  candidates.reverse()
  const batch = candidates.slice(0, EVENT_TRIGGER_MAX_EVENTS_PER_POLL)
  const events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] = []
  for (const candidate of batch) {
    const row = candidate.row
    const truncate = (value: unknown): string => {
      if (typeof value !== 'string') return ''
      return value.length > MAX_NAME_CHARS ? value.slice(0, MAX_NAME_CHARS - 1) + '…' : value
    }
    events.push({
      id: candidate.id,
      payload: {
        id: candidate.id,
        name: truncate(row.name),
        type: typeof row.type === 'string' ? row.type : '',
        createdAt: typeof row.createdAt === 'string' ? row.createdAt : '',
        updatedAt: typeof row.updatedAt === 'string' ? row.updatedAt : '',
      },
      cursor: { lastId: candidate.id },
    })
  }
  return { events }
}

export const codaEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, config, cursor): Promise<EventTriggerPollResult> {
    const token = String(ctx.auth.apiKey || ctx.auth.accessToken || '')
    if (!token) throw new EventTriggerPollError('auth', 'Coda credential has no API token', 401)

    const docId = typeof config.docId === 'string' ? config.docId.trim() : ''
    if (!docId) throw new EventTriggerPollError('permanent', 'Coda trigger needs a docId')
    const tableId = typeof config.tableId === 'string' ? config.tableId.trim() : ''
    if (!tableId) throw new EventTriggerPollError('permanent', 'Coda trigger needs a tableId')

    // Baseline: cursor at "now", nothing fires, nothing is fetched.
    if (cursor === null || cursor === undefined) {
      return { events: [], nextCursor: { lastId: '' } }
    }

    const parsed = typeof cursor === 'object' && cursor !== null ? (cursor as { lastId?: unknown }) : {}
    const lastId = typeof parsed.lastId === 'string' ? parsed.lastId : ''

    const response = await fetchWithoutRedirects(`${CODA_BASE}/api/v1/docs/${encodeURIComponent(docId)}/tables/${encodeURIComponent(tableId)}/rows?limit=${EVENT_TRIGGER_MAX_EVENTS_PER_POLL * 2}&sort=createdTime&descending=true`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      signal: ctx.signal ?? AbortSignal.timeout(20_000),
    })
    const body = await readBoundedJson<unknown>(response)
    throwForProviderStatus('Coda', response, body, { notFoundIsPermanent: true })
    const { events } = parseCodaRowsResponse(body, { lastId })
    const nextCursor = events.length > 0 ? events[events.length - 1].cursor : { lastId }
    return { events, nextCursor }
  },
}
