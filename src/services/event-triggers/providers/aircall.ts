// Aircall "new call" event trigger provider.
//
// GET /v1/calls?per_page=N returns calls newest-first (Aircall's default
// sort is by created_at desc). We use the call id (numeric, sortable) as
// the cursor. Auth is HTTP Basic with api_id as the username and
// api_token as the password.
//
// Baseline (cursor null): cursor at "now", nothing fires, no API call — a
// new trigger never replays the company's existing calls.
//
// Payload: call id, direction, status, started at, ended at, duration,
// phone number, contact id. Never carries the Aircall api_id or api_token.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { EVENT_TRIGGER_MAX_EVENTS_PER_POLL } from '../helpers'
import { selectEventsAfterCursor, throwForProviderStatus } from './shared'

const AIRCALL_BASE = 'https://api.aircall.io'

export interface AircallCursor {
  lastId: string
}

/** Parse an Aircall calls-list response against the cursor. Exported for tests. */
export function parseAircallCallsResponse(
  body: unknown,
  cursor: AircallCursor,
  limit = EVENT_TRIGGER_MAX_EVENTS_PER_POLL,
): { events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] } {
  const data = (body && typeof body === 'object' ? (body as Record<string, unknown>).calls : null) as Record<string, unknown>[] | null
  if (!Array.isArray(data)) return { events: [] }
  const seen = new Set<string>()
  const candidates: { id: string; numericId: number; call: Record<string, unknown> }[] = []
  for (const raw of data) {
    if (!raw || typeof raw !== 'object') continue
    const call = raw as Record<string, unknown>
    const id = typeof call.id === 'number' ? String(call.id) : (typeof call.id === 'string' && /^\d+$/.test(call.id) ? call.id : '')
    if (!id || seen.has(id)) continue
    const numericId = Number(id)
    if (!Number.isFinite(numericId)) continue
    seen.add(id)

    candidates.push({ id, numericId, call })
  }
  // Oldest first.
  candidates.sort((a, b) => a.numericId - b.numericId)
  const batch = selectEventsAfterCursor(candidates, cursor.lastId, limit)
  const events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] = []
  for (const candidate of batch) {
    const call = candidate.call
    const contact = call.contact && typeof call.contact === 'object' ? (call.contact as Record<string, unknown>) : {}
    events.push({
      id: candidate.id,
      payload: {
        id: candidate.id,
        direction: typeof call.direction === 'string' ? call.direction : '',
        status: typeof call.status === 'string' ? call.status : '',
        startedAt: typeof call.started_at === 'string' ? call.started_at : '',
        endedAt: typeof call.ended_at === 'string' ? call.ended_at : '',
        duration: typeof call.duration === 'number' ? call.duration : null,
        phoneNumber: typeof call.number === 'string' ? call.number : (typeof call.phone_number === 'string' ? call.phone_number : ''),
        contactId: typeof contact.id === 'number' ? contact.id : null,
        userId: Array.isArray(call.users) && call.users.length > 0 ? (typeof (call.users as Record<string, unknown>[])[0]?.id === 'number' ? (call.users as Record<string, unknown>[])[0].id : null) : null,
      },
      cursor: { lastId: candidate.id },
    })
  }
  return { events }
}

export const aircallEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, _config, cursor): Promise<EventTriggerPollResult> {
    const apiId = String(ctx.auth.apiId || ctx.auth.api_id || ctx.auth.username || '')
    const apiToken = String(ctx.auth.apiToken || ctx.auth.api_token || ctx.auth.password || ctx.auth.apiKey || '')
    if (!apiId || !apiToken) throw new EventTriggerPollError('auth', 'Aircall credential needs an api_id and api_token', 401)

    const baseline = cursor === null || cursor === undefined

    const parsed = typeof cursor === 'object' && cursor !== null ? (cursor as { lastId?: unknown }) : {}
    const lastId = typeof parsed.lastId === 'string' ? parsed.lastId : ''

    const allCalls: Record<string, unknown>[] = []
    let nextUrl = `${AIRCALL_BASE}/v1/calls?page=1&per_page=50&order=desc`
    let foundCursor = !lastId
    for (let page = 0; page < (baseline ? 1 : 20) && nextUrl; page++) {
      const parsedUrl = new URL(nextUrl)
      if (parsedUrl.origin !== AIRCALL_BASE || parsedUrl.pathname !== '/v1/calls') {
        throw new EventTriggerPollError('server', 'Aircall returned an unexpected pagination URL')
      }
      const response = await fetchWithoutRedirects(parsedUrl.toString(), {
        method: 'GET',
        headers: { Authorization: 'Basic ' + Buffer.from(`${apiId}:${apiToken}`).toString('base64'), Accept: 'application/json' },
        signal: ctx.signal ?? AbortSignal.timeout(20_000),
      })
      const body = await readBoundedJson<unknown>(response)
      throwForProviderStatus('Aircall', response, body, { notFoundIsPermanent: true })
      const root = body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : {}
      const calls = Array.isArray(root.calls) ? root.calls as Record<string, unknown>[] : []
      allCalls.push(...calls)
      if (lastId && calls.some(call => call && String(call.id) === lastId)) {
        foundCursor = true
        break
      }
      const meta = root.meta && typeof root.meta === 'object' ? root.meta as Record<string, unknown> : {}
      nextUrl = typeof meta.next_page_link === 'string' ? meta.next_page_link : ''
      if (baseline) break
    }

    if (!baseline && lastId && !foundCursor && nextUrl) {
      throw new EventTriggerPollError('server', 'Aircall call backlog exceeds the bounded pagination window; retrying without advancing the cursor')
    }
    const { events } = parseAircallCallsResponse({ calls: allCalls }, { lastId }, baseline ? Number.POSITIVE_INFINITY : undefined)
    if (baseline) {
      return { events: [], nextCursor: events.length > 0 ? events[events.length - 1].cursor : { lastId } }
    }
    const nextCursor = events.length > 0 ? events[events.length - 1].cursor : { lastId }
    return { events, nextCursor }
  },
}
