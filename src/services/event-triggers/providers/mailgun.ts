// Mailgun "new event" event trigger provider.
//
// GET /v3/{domain}/events returns events newest-first. We use a
// (timestamp, event-id) composite as the cursor.
//
// Baseline (cursor null): cursor at "now", nothing fires, no API call — a
// new trigger never replays the account's existing events.
//
// Payload: event id, type, recipient, subject, message id, timestamp.
// Never carries the Mailgun API key.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { EVENT_TRIGGER_MAX_EVENTS_PER_POLL } from '../helpers'
import { throwForProviderStatus } from './shared'

const MAILGUN_US_BASE = 'https://api.mailgun.net/v3'
const MAILGUN_EU_BASE = 'https://api.eu.mailgun.net/v3'

function mailgunBase(ctx: { auth: Record<string, unknown> }): string {
  const region = String((ctx.auth as Record<string, unknown>).region || '').toLowerCase()
  return region === 'eu' ? MAILGUN_EU_BASE : MAILGUN_US_BASE
}

export interface MailgunCursor {
  lastId: string
}

/** Parse a Mailgun events-list response against the cursor. Exported for tests. */
export function parseMailgunEventsResponse(
  body: unknown,
  cursor: MailgunCursor,
): { events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] } {
  const items = (body && typeof body === 'object' ? (body as Record<string, unknown>).items : null) as Record<string, unknown>[] | null
  if (!Array.isArray(items)) return { events: [] }
  const seen = new Set<string>([cursor.lastId])
  const candidates: { id: string; event: Record<string, unknown> }[] = []
  for (const raw of items) {
    if (!raw || typeof raw !== 'object') continue
    const event = raw as Record<string, unknown>
    const id = typeof event.id === 'string' ? event.id : ''
    if (!id || seen.has(id)) continue
    if (cursor.lastId && id === cursor.lastId) continue
    candidates.push({ id, event })
  }
  // Mailgun returns newest-first; reverse to oldest-first.
  candidates.reverse()
  const batch = candidates.slice(0, EVENT_TRIGGER_MAX_EVENTS_PER_POLL)
  const events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] = []
  for (const candidate of batch) {
    const event = candidate.event
    const message = event.message && typeof event.message === 'object' ? (event.message as Record<string, unknown>) : {}
    events.push({
      id: candidate.id,
      payload: {
        id: candidate.id,
        event: typeof event.event === 'string' ? event.event : '',
        recipient: typeof event.recipient === 'string' ? event.recipient : '',
        subject: typeof message.subject === 'string' ? message.subject : '',
        messageId: typeof message['message-id'] === 'string' ? message['message-id'] : '',
        timestamp: typeof event.timestamp === 'number' ? event.timestamp : null,
      },
      cursor: { lastId: candidate.id },
    })
  }
  return { events }
}

export const mailgunEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, config, cursor): Promise<EventTriggerPollResult> {
    const apiKey = String(ctx.auth.apiKey || '')
    if (!apiKey) throw new EventTriggerPollError('auth', 'Mailgun credential has no API key', 401)
    const domain = String((ctx.auth as Record<string, unknown>).domain || (ctx.auth as Record<string, unknown>).site || config.domain || '')
    if (!domain) throw new EventTriggerPollError('permanent', 'Mailgun trigger needs the sending domain on the credential (set "domain")')

    // Baseline: cursor at "now", nothing fires, nothing is fetched.
    if (cursor === null || cursor === undefined) {
      return { events: [], nextCursor: { lastId: '' } }
    }

    const parsed = typeof cursor === 'object' && cursor !== null ? (cursor as { lastId?: unknown }) : {}
    const lastId = typeof parsed.lastId === 'string' ? parsed.lastId : ''

    const params = new URLSearchParams({ limit: String(EVENT_TRIGGER_MAX_EVENTS_PER_POLL * 2) })
    if (typeof config.event === 'string' && config.event.trim()) params.set('event', config.event.trim())
    const response = await fetchWithoutRedirects(`${mailgunBase(ctx)}/${encodeURIComponent(domain)}/events?${params.toString()}`, {
      method: 'GET',
      headers: { Authorization: 'Basic ' + Buffer.from(`api:${apiKey}`).toString('base64'), Accept: 'application/json' },
      signal: ctx.signal ?? AbortSignal.timeout(20_000),
    })
    const body = await readBoundedJson<unknown>(response)
    throwForProviderStatus('Mailgun', response, body, { notFoundIsPermanent: true })
    const { events } = parseMailgunEventsResponse(body, { lastId })
    const nextCursor = events.length > 0 ? events[events.length - 1].cursor : { lastId }
    return { events, nextCursor }
  },
}
