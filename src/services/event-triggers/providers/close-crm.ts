// Close CRM "new lead" event trigger.
//
// Close's Event Log API explicitly warns that events can become visible in a
// different order from when they were triggered. Its documented strategy is
// to scan an overlapping recent time window and deduplicate event ids. We
// retain a five-minute overlap and a bounded set of seen ids in the cursor.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { EVENT_TRIGGER_MAX_EVENTS_PER_POLL } from '../helpers'
import { throwForProviderStatus } from './shared'

const CLOSE_BASE = 'https://api.close.com/api/v1'
const MAX_EVENT_PAGES_PER_POLL = 20
const OVERLAP_MS = 5 * 60_000
const MAX_SEEN_EVENTS = 5_000
const MAX_PAYLOAD_BYTES = 8 * 1024

export interface CloseSeenEvent {
  id: string
  dateUpdated: string
}

export interface CloseCrmCursor {
  watermark: string
  seen: CloseSeenEvent[]
}

type CloseEvent = { id: string; payload: Record<string, unknown>; cursor: unknown }

function safeEventObject(value: unknown): unknown {
  const redact = (input: unknown, depth = 0): unknown => {
    if (depth > 6) return '[truncated]'
    if (Array.isArray(input)) return input.slice(0, 50).map(item => redact(item, depth + 1))
    if (!input || typeof input !== 'object') return input
    const output: Record<string, unknown> = {}
    for (const [key, nested] of Object.entries(input as Record<string, unknown>)) {
      if (/(api.?key|token|secret|password|authorization|credential|private.?key)/i.test(key)) continue
      output[key] = redact(nested, depth + 1)
    }
    return output
  }
  const result = redact(value)
  return Buffer.byteLength(JSON.stringify(result) ?? '', 'utf8') > MAX_PAYLOAD_BYTES ? '[truncated]' : result
}

/** Parse Close Event Log entries newest-first, returning unseen events oldest-first. */
export function parseCloseCrmEventsResponse(
  body: unknown,
  cursor: CloseCrmCursor,
  windowStart: string,
  limit = EVENT_TRIGGER_MAX_EVENTS_PER_POLL,
): { events: CloseEvent[]; seen: CloseSeenEvent[] } {
  const root = body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : {}
  const data = Array.isArray(root.data) ? root.data as Record<string, unknown>[] : []
  const seen = new Map<string, string>()
  for (const item of Array.isArray(cursor.seen) ? cursor.seen : []) {
    if (item && typeof item.id === 'string') seen.set(item.id, item.dateUpdated || '')
  }

  const candidates: { id: string; dateUpdated: string; event: Record<string, unknown> }[] = []
  const dedupe = new Set<string>()
  for (const event of data) {
    if (!event || typeof event !== 'object') continue
    const id = typeof event.id === 'string' ? event.id : ''
    const dateUpdated = typeof event.date_updated === 'string' ? event.date_updated : ''
    if (!id || dedupe.has(id) || (dateUpdated && dateUpdated < windowStart)) continue
    dedupe.add(id)
    candidates.push({ id, dateUpdated, event })
  }

  candidates.reverse()
  const unseen = candidates.filter(candidate => !seen.has(candidate.id))
  const selected = unseen.slice(0, limit)
  const events: CloseEvent[] = []
  const nextSeen = [...seen.entries()]
    .filter(([, dateUpdated]) => Boolean(dateUpdated) && dateUpdated >= windowStart)
    .map(([id, dateUpdated]) => ({ id, dateUpdated }))

  for (const candidate of selected) {
    const event = candidate.event
    const payload: Record<string, unknown> = {
      id: candidate.id,
      action: typeof event.action === 'string' ? event.action : '',
      objectType: typeof event.object_type === 'string' ? event.object_type : '',
      objectId: typeof event.object_id === 'string' ? event.object_id : '',
      leadId: typeof event.lead_id === 'string' ? event.lead_id : '',
      dateCreated: typeof event.date_created === 'string' ? event.date_created : '',
      dateUpdated: candidate.dateUpdated,
      userId: typeof event.user_id === 'string' ? event.user_id : '',
      data: safeEventObject(event.data),
      previousData: safeEventObject(event.previous_data),
    }
    events.push({
      id: candidate.id,
      payload,
      cursor: {
        watermark: cursor.watermark,
        seen: [...nextSeen, { id: candidate.id, dateUpdated: candidate.dateUpdated }].slice(-MAX_SEEN_EVENTS),
      },
    })
    nextSeen.push({ id: candidate.id, dateUpdated: candidate.dateUpdated })
  }

  return { events, seen: nextSeen.slice(-MAX_SEEN_EVENTS) }
}

export const closeCrmEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, _config, cursor): Promise<EventTriggerPollResult> {
    const apiKey = String(ctx.auth.apiKey || ctx.auth.accessToken || '')
    if (!apiKey) throw new EventTriggerPollError('auth', 'Close CRM credential has no API key', 401)

    const baseline = cursor === null || cursor === undefined
    const now = new Date().toISOString()
    const parsed: CloseCrmCursor = cursor && typeof cursor === 'object' && typeof (cursor as CloseCrmCursor).watermark === 'string'
      ? cursor as CloseCrmCursor
      : { watermark: now, seen: [] }
    const watermarkMs = Date.parse(parsed.watermark)
    const windowStart = new Date(Number.isFinite(watermarkMs) ? Math.max(0, watermarkMs - OVERLAP_MS) : Date.now() - OVERLAP_MS).toISOString()
    const allEvents: Record<string, unknown>[] = []
    let pageCursor = ''
    let hasMoreInWindow = false

    for (let page = 0; page < MAX_EVENT_PAGES_PER_POLL; page++) {
      const query = new URLSearchParams({
        object_type: 'lead',
        action: 'created',
        _limit: '50',
      })
      if (pageCursor) query.set('_cursor', pageCursor)
      else query.set('date_updated__gte', windowStart)
      const response = await fetchWithoutRedirects(`${CLOSE_BASE}/event/?${query.toString()}`, {
        method: 'GET',
        headers: { Authorization: 'Basic ' + Buffer.from(`${apiKey}:`).toString('base64'), Accept: 'application/json' },
        signal: ctx.signal ?? AbortSignal.timeout(20_000),
      })
      const body = await readBoundedJson<unknown>(response)
      throwForProviderStatus('Close CRM', response, body, { notFoundIsPermanent: true })
      const root = body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : {}
      const pageEvents = Array.isArray(root.data) ? root.data as Record<string, unknown>[] : []
      allEvents.push(...pageEvents)

      const oldest = pageEvents[pageEvents.length - 1]
      const oldestDate = oldest && typeof oldest.date_updated === 'string' ? oldest.date_updated : ''
      const cursorNext = typeof root.cursor_next === 'string' ? root.cursor_next : ''
      if (!cursorNext || pageEvents.length === 0 || (oldestDate && oldestDate < windowStart)) {
        hasMoreInWindow = false
        break
      }
      pageCursor = cursorNext
      hasMoreInWindow = true
    }

    if (hasMoreInWindow) {
      throw new EventTriggerPollError('server', 'Close CRM audit window exceeds the bounded pagination window; retrying without advancing the watermark')
    }

    const { events, seen } = parseCloseCrmEventsResponse(
      { data: allEvents },
      parsed,
      windowStart,
      baseline ? Number.POSITIVE_INFINITY : EVENT_TRIGGER_MAX_EVENTS_PER_POLL,
    )

    if (baseline) {
      return { events: [], nextCursor: { watermark: now, seen } }
    }

    if (events.length > 0) {
      return { events, nextCursor: events[events.length - 1].cursor }
    }
    return { events: [], nextCursor: { watermark: now, seen } }
  },
}
