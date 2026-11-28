// Coda "new row" event trigger provider.
//
// Uses Coda's incremental syncToken and pageToken contract. The initial poll
// establishes a sync watermark without replaying existing rows. Later polls
// process every changed page in order and advance the sync token only after
// the final row in the current page has been successfully delivered.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { EVENT_TRIGGER_MAX_EVENTS_PER_POLL } from '../helpers'
import { throwForProviderStatus } from './shared'

const CODA_BASE = 'https://coda.io/apis/v1'
const MAX_NAME_CHARS = 200
const MAX_ROW_BYTES = 8 * 1024
const SENSITIVE_KEY = /(api.?key|access.?token|refresh.?token|token|secret|password|authorization|credential|private.?key|service.?role)/i

export interface CodaTriggerConfig {
  docId: string
  tableId: string
}

export interface CodaCursor {
  syncToken?: string
  pageToken?: string
  offset?: number
  nextSyncToken?: string
  /** Legacy cursor support for triggers created by the previous implementation. */
  lastId?: string
}

type CodaEvent = { id: string; payload: Record<string, unknown>; cursor: unknown }

function redactValues(value: unknown, depth = 0): unknown {
  if (depth > 8) return '[truncated]'
  if (Array.isArray(value)) return value.slice(0, 100).map(item => redactValues(item, depth + 1))
  if (!value || typeof value !== 'object') return value
  const result: Record<string, unknown> = {}
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (SENSITIVE_KEY.test(key)) continue
    result[key] = redactValues(item, depth + 1)
  }
  return result
}

/** Parse a Coda rows-list response in the API's createdAt-ascending order. */
export function parseCodaRowsResponse(
  body: unknown,
  cursor: CodaCursor = {},
): { events: CodaEvent[] } {
  const root = body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : {}
  const rows = Array.isArray(root.items) ? root.items as Record<string, unknown>[] : []
  const cursorIndex = cursor.lastId ? rows.findIndex(row => row && row.id === cursor.lastId) : -1
  const start = cursor.offset && cursor.offset > 0 ? cursor.offset : cursorIndex >= 0 ? cursorIndex + 1 : 0
  const candidates = rows.slice(start)
  const events: CodaEvent[] = []
  const seen = new Set<string>()
  for (const row of candidates.slice(0, EVENT_TRIGGER_MAX_EVENTS_PER_POLL)) {
    if (!row || typeof row !== 'object' || typeof row.id !== 'string' || !row.id || seen.has(row.id)) continue
    seen.add(row.id)
    const name = typeof row.name === 'string' ? row.name : ''
    const values = redactValues(row.values)
    let payload: Record<string, unknown> = {
      id: row.id,
      name: name.length > MAX_NAME_CHARS ? name.slice(0, MAX_NAME_CHARS - 1) + '…' : name,
      type: typeof row.type === 'string' ? row.type : '',
      createdAt: typeof row.createdAt === 'string' ? row.createdAt : '',
      updatedAt: typeof row.updatedAt === 'string' ? row.updatedAt : '',
      values: values && typeof values === 'object' ? values : {},
    }
    if (Buffer.byteLength(JSON.stringify(payload) ?? '', 'utf8') > MAX_ROW_BYTES) {
      payload = {
        id: row.id,
        name: payload.name,
        createdAt: payload.createdAt,
        updatedAt: payload.updatedAt,
        truncated: true,
      }
    }
    events.push({ id: row.id, payload, cursor: { lastId: row.id } })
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

    const baseline = cursor === null || cursor === undefined
    const parsed = cursor && typeof cursor === 'object' ? cursor as CodaCursor : {}
    const syncToken = typeof parsed.syncToken === 'string' ? parsed.syncToken : ''
    const pageToken = typeof parsed.pageToken === 'string' ? parsed.pageToken : ''
    const offset = Number.isInteger(parsed.offset) && Number(parsed.offset) > 0 ? Number(parsed.offset) : 0

    const query = new URLSearchParams()
    if (pageToken) {
      // Coda pageToken is opaque and encodes the original list parameters.
      query.set('pageToken', pageToken)
    } else {
      query.set('limit', '100')
      query.set('sortBy', 'createdAt')
      query.set('valueFormat', 'simpleWithArrays')
      if (syncToken) query.set('syncToken', syncToken)
    }

    const response = await fetchWithoutRedirects(
      `${CODA_BASE}/docs/${encodeURIComponent(docId)}/tables/${encodeURIComponent(tableId)}/rows?${query.toString()}`,
      {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        signal: ctx.signal ?? AbortSignal.timeout(20_000),
      },
    )
    const body = await readBoundedJson<unknown>(response)
    throwForProviderStatus('Coda', response, body, { notFoundIsPermanent: true })

    const root = body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : {}
    const nextPageToken = typeof root.nextPageToken === 'string' && root.nextPageToken ? root.nextPageToken : ''
    const nextSyncToken = typeof root.nextSyncToken === 'string' && root.nextSyncToken
      ? root.nextSyncToken
      : typeof parsed.nextSyncToken === 'string' ? parsed.nextSyncToken : ''

    if (baseline) {
      if (!nextSyncToken) throw new EventTriggerPollError('server', 'Coda did not return a sync token for the initial row snapshot')
      return { events: [], nextCursor: { syncToken: nextSyncToken, offset: 0 } }
    }

    if (!syncToken) {
      // Old lastId-only cursors cannot safely represent a Coda incremental
      // sync. Establish a fresh snapshot rather than replaying historical rows.
      if (!nextSyncToken) throw new EventTriggerPollError('server', 'Coda did not return a sync token while reinitializing')
      return { events: [], nextCursor: { syncToken: nextSyncToken, offset: 0 } }
    }

    const parsedPage = parseCodaRowsResponse(body, { offset })
    const items = Array.isArray(root.items) ? root.items : []
    const events = parsedPage.events.map((event, index) => {
      const processedOffset = offset + index + 1
      const pageIsComplete = processedOffset >= items.length
      const eventCursor: CodaCursor = pageIsComplete
        ? nextPageToken
          ? { syncToken, pageToken: nextPageToken, offset: 0, nextSyncToken }
          : { syncToken: nextSyncToken || syncToken, offset: 0 }
        : { syncToken, pageToken: pageToken || undefined, offset: processedOffset, nextSyncToken }
      return { ...event, cursor: eventCursor }
    })

    if (events.length > 0) return { events, nextCursor: events[events.length - 1].cursor }

    if (nextPageToken) {
      return { events: [], nextCursor: { syncToken, pageToken: nextPageToken, offset: 0, nextSyncToken } }
    }
    return { events: [], nextCursor: { syncToken: nextSyncToken || syncToken, offset: 0 } }
  },
}
