// Close CRM "new lead" event trigger.
//
// The lead list endpoint is a search-index snapshot and can surface updated
// existing leads as though they were new. The Event Log API provides an
// explicit object_type=lead, action=created stream with cursor pagination.
// Scan pages until the prior event cursor is reached so bursts over one page
// are not silently skipped.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { EVENT_TRIGGER_MAX_EVENTS_PER_POLL } from '../helpers'
import { throwForProviderStatus } from './shared'

const CLOSE_BASE = 'https://api.close.com/api/v1'
const MAX_EVENT_PAGES_PER_POLL = 10
const MAX_PAYLOAD_BYTES = 8 * 1024

export interface CloseCrmCursor {
  lastId: string
  lastDateUpdated?: string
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

/** Parse Close Event Log entries. The API orders them latest-first. */
export function parseCloseCrmEventsResponse(
  body: unknown,
  cursor: CloseCrmCursor,
  limit = EVENT_TRIGGER_MAX_EVENTS_PER_POLL,
): { events: CloseEvent[] } {
  const root = body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : {}
  const data = Array.isArray(root.data) ? root.data as Record<string, unknown>[] : []
  const seen = new Set<string>()
  const candidates: { id: string; dateUpdated: string; event: Record<string, unknown> }[] = []
  for (const event of data) {
    if (!event || typeof event !== 'object') continue
    const id = typeof event.id === 'string' ? event.id : ''
    if (!id || seen.has(id)) continue
    seen.add(id)
    candidates.push({
      id,
      dateUpdated: typeof event.date_updated === 'string' ? event.date_updated : '',
      event,
    })
  }
  candidates.reverse()
  const cursorIndex = cursor.lastId ? candidates.findIndex(item => item.id === cursor.lastId) : -1
  const afterCursor = cursorIndex >= 0
    ? candidates.slice(cursorIndex + 1)
    : cursor.lastDateUpdated
      ? candidates.filter(item => item.dateUpdated && item.dateUpdated >= cursor.lastDateUpdated!)
      : candidates
  const events: CloseEvent[] = []
  for (const candidate of afterCursor.slice(0, limit)) {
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
    }
    events.push({
      id: candidate.id,
      payload,
      cursor: { lastId: candidate.id, lastDateUpdated: candidate.dateUpdated || undefined },
    })
  }
  return { events }
}

export const closeCrmEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, _config, cursor): Promise<EventTriggerPollResult> {
    const apiKey = String(ctx.auth.apiKey || ctx.auth.accessToken || '')
    if (!apiKey) throw new EventTriggerPollError('auth', 'Close CRM credential has no API key', 401)

    const baseline = cursor === null || cursor === undefined
    const parsed = cursor && typeof cursor === 'object' ? cursor as CloseCrmCursor : { lastId: '' }
    const allEvents: Record<string, unknown>[] = []
    let pageCursor = ''
    let foundPreviousCursor = !parsed.lastId
    let cursorNext = ''

    for (let page = 0; page < (baseline ? 1 : MAX_EVENT_PAGES_PER_POLL); page++) {
      const query = new URLSearchParams({
        object_type: 'lead',
        action: 'created',
        _limit: '50',
      })
      if (pageCursor) query.set('_cursor', pageCursor)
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
      if (parsed.lastId && pageEvents.some(event => event && event.id === parsed.lastId)) {
        foundPreviousCursor = true
        break
      }
      cursorNext = typeof root.cursor_next === 'string' ? root.cursor_next : ''
      if (!cursorNext || pageEvents.length === 0) break
      pageCursor = cursorNext
    }

    const combined = { data: allEvents }
    const { events } = parseCloseCrmEventsResponse(combined, baseline ? { lastId: '' } : parsed, baseline ? Number.POSITIVE_INFINITY : EVENT_TRIGGER_MAX_EVENTS_PER_POLL)

    if (baseline) {
      const newest = events.length > 0 ? events[events.length - 1].cursor : { lastId: '' }
      return { events: [], nextCursor: newest }
    }

    if (parsed.lastId && !foundPreviousCursor && cursorNext) {
      throw new EventTriggerPollError('server', 'Close CRM event backlog exceeds the bounded pagination window; retrying without advancing the cursor')
    }

    const nextCursor = events.length > 0 ? events[events.length - 1].cursor : parsed
    return { events, nextCursor }
  },
}
