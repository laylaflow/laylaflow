// Customer.io workspace audit activity event trigger.
//
// Customer.io's Track API is an ingestion API; it does not expose a global
// GET /events feed. Poll the App API workspace audit log instead. The API
// supports ascending cursor-based reads; the last delivered entry id is the
// durable cursor. The initial poll snapshots the latest audit entry so old
// activity is not replayed.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { EVENT_TRIGGER_MAX_EVENTS_PER_POLL } from '../helpers'
import { selectEventsAfterCursor, throwForProviderStatus } from './shared'

const CUSTOMER_IO_US_BASE = 'https://api.customer.io'
const CUSTOMER_IO_EU_BASE = 'https://api-eu.customer.io'

function customerIoApiBase(ctx: { auth: Record<string, unknown> }): string {
  const region = String(ctx.auth.region || '').trim().toLowerCase()
  return region === 'eu' || region === 'europe' ? CUSTOMER_IO_EU_BASE : CUSTOMER_IO_US_BASE
}
const MAX_NAME_CHARS = 200
const MAX_AUDIT_DATA_BYTES = 4 * 1024

export interface CustomerIoCursor {
  lastId: string
  startTime?: string
}

type CustomerIoEvent = { id: string; payload: Record<string, unknown>; cursor: unknown }

function safeAuditData(value: unknown): unknown {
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
  if (Buffer.byteLength(JSON.stringify(result) ?? '', 'utf8') > MAX_AUDIT_DATA_BYTES) return '[truncated]'
  return result
}

/** Parse workspace audit entries returned oldest-first by Customer.io. */
export function parseCustomerIoEventsResponse(
  body: unknown,
  cursor: CustomerIoCursor,
  limit = EVENT_TRIGGER_MAX_EVENTS_PER_POLL,
): { events: CustomerIoEvent[] } {
  const root = body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : {}
  const rows = Array.isArray(root.data) ? root.data as Record<string, unknown>[] : []
  const seen = new Set<string>()
  const candidates: { id: string; entry: Record<string, unknown> }[] = []
  for (const entry of rows) {
    if (!entry || typeof entry !== 'object') continue
    const id = typeof entry.id === 'number' ? String(entry.id) : typeof entry.id === 'string' ? entry.id : ''
    if (!id) continue
    seen.add(id)

    candidates.push({ id, entry })
  }

  const events: CustomerIoEvent[] = []
  for (const candidate of selectEventsAfterCursor(candidates, cursor.lastId, limit)) {
    const entry = candidate.entry
    const action = typeof entry.action === 'string' ? entry.action : ''
    const objectType = typeof entry.object_type === 'string' ? entry.object_type : ''
    const objectId = typeof entry.object_id === 'string' || typeof entry.object_id === 'number' ? String(entry.object_id) : ''
    events.push({
      id: candidate.id,
      payload: {
        id: candidate.id,
        action: action.length > MAX_NAME_CHARS ? action.slice(0, MAX_NAME_CHARS - 1) + '…' : action,
        objectType,
        objectId,
        timestamp: typeof entry.timestamp === 'number' ? entry.timestamp : null,
        userId: typeof entry.user_id === 'number' ? entry.user_id : null,
        serviceAccountId: typeof entry.service_account_id === 'number' ? entry.service_account_id : null,
        data: safeAuditData(entry.data),
        changedFrom: safeAuditData(entry.changed_from),
        changedTo: safeAuditData(entry.changed_to),
      },
      cursor: { lastId: candidate.id },
    })
  }
  return { events }
}

export const customerIoEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, _config, cursor): Promise<EventTriggerPollResult> {
    const apiKey = String(ctx.auth.apiKey || ctx.auth.accessToken || '')
    if (!apiKey) throw new EventTriggerPollError('auth', 'Customer.io requires an App API private key with workspace audit-log access', 401)

    const baseline = cursor === null || cursor === undefined
    // Capture this before the request. If the baseline is empty, an audit
    // entry created while the request is in flight must still be polled next.
    const baselineStartTime = baseline ? new Date().toISOString() : ''
    const baseUrl = customerIoApiBase(ctx)
    const parsed = cursor && typeof cursor === 'object' ? cursor as CustomerIoCursor : { lastId: '' }
    const query = new URLSearchParams()
    query.set('limit', baseline ? '1' : '100')
    if (baseline) {
      query.set('sort_order', 'desc')
    } else {
      query.set('sort_order', 'asc')
      if (parsed.lastId) query.set('cursor', parsed.lastId)
      else query.set('start_time', typeof parsed.startTime === 'string' ? parsed.startTime : new Date().toISOString())
    }

    const response = await fetchWithoutRedirects(`${baseUrl}/v1/audit_logs?${query.toString()}`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
      signal: ctx.signal ?? AbortSignal.timeout(20_000),
    })
    const body = await readBoundedJson<unknown>(response)
    throwForProviderStatus('Customer.io', response, body, { notFoundIsPermanent: true })

    const root = body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : {}
    const rows = Array.isArray(root.data) ? root.data as Record<string, unknown>[] : []
    if (baseline) {
      const latest = rows[0]
      const latestId = latest && (typeof latest.id === 'number' || typeof latest.id === 'string') ? String(latest.id) : ''
      return { events: [], nextCursor: { lastId: latestId, ...(latestId ? {} : { startTime: baselineStartTime }) } }
    }

    const { events } = parseCustomerIoEventsResponse(body, { lastId: parsed.lastId || '' })
    return { events, nextCursor: events.length > 0 ? events[events.length - 1].cursor : parsed }
  },
}
