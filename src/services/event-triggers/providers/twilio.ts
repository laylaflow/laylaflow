// Twilio "new message" (incoming SMS or WhatsApp) event trigger provider.
//
// GET /2010-04-01/Accounts/{sid}/Messages.json?DateSent>={day} lists messages from that day on, newest first. Twilio
// can only filter by calendar day, so the exact time cursor is applied here, and only messages the account RECEIVED
// (direction "inbound") are delivered; messages the account sent are never triggers.
//
// Baseline (cursor null): cursor at "now", nothing fires, no API call.
// Payload: message sid, from, to, body, number of media files, sent time. Never carries the auth token.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { throwForProviderStatus } from './shared'
import { parseWindowCursor, pickFresh, startWindowCursor, str, toMs, type WindowCursor } from './window-cursor'

const ACCOUNT_SID = /^AC[0-9a-fA-F]{32}$/

export function parseTwilioMessages(body: unknown, cursor: WindowCursor) {
  const rows = body && typeof body === 'object' && Array.isArray((body as { messages?: unknown }).messages) ? (body as { messages: Record<string, unknown>[] }).messages : []
  return pickFresh(rows.filter(row => row && row.direction === 'inbound'), cursor,
    row => toMs(row.date_sent) ?? toMs(row.date_created),
    row => (typeof row.sid === 'string' ? row.sid : null),
    row => ({
      sid: row.sid, from: str(row.from), to: str(row.to), body: str(row.body, 4000),
      mediaCount: Number(row.num_media) || 0, sentAt: str(row.date_sent) || str(row.date_created),
    }))
}

export const twilioEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, _config, cursor): Promise<EventTriggerPollResult> {
    let { username, password } = ctx.auth
    if ((!username || !password) && ctx.auth.apiKey) {
      const raw = String(ctx.auth.apiKey)
      const separator = raw.indexOf(':')
      if (separator > 0) { username = raw.slice(0, separator); password = raw.slice(separator + 1) }
    }
    if (!username || !password) throw new EventTriggerPollError('auth', 'Twilio Account SID and Auth Token are required', 401)
    if (!ACCOUNT_SID.test(username)) throw new EventTriggerPollError('permanent', 'Twilio trigger needs the Account SID (it starts with AC) as the username')
    if (cursor === null || cursor === undefined) return { events: [], nextCursor: startWindowCursor() }
    const state = parseWindowCursor(cursor)
    const params = new URLSearchParams({ PageSize: '100', 'DateSent>': new Date(state.since - 86_400_000).toISOString().slice(0, 10) })
    const response = await fetchWithoutRedirects(`https://api.twilio.com/2010-04-01/Accounts/${username}/Messages.json?${params.toString()}`, {
      method: 'GET',
      headers: { Authorization: 'Basic ' + Buffer.from(`${username}:${password}`).toString('base64'), Accept: 'application/json' },
      signal: ctx.signal ?? AbortSignal.timeout(20_000),
    })
    const body = await readBoundedJson<unknown>(response)
    throwForProviderStatus('Twilio', response, body)
    const events = parseTwilioMessages(body, state)
    return { events, nextCursor: events.length > 0 ? events[events.length - 1].cursor : state }
  },
}
