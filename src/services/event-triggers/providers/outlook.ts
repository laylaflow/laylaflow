// Outlook (Microsoft 365) "new email" event trigger provider.
//
// GET /v1.0/me/mailFolders/inbox/messages?$filter=receivedDateTime ge {time}&$orderby=receivedDateTime asc lists mail
// that reached the inbox since the cursor, oldest first. Only the inbox is watched (not sent, drafts or junk).
//
// Baseline (cursor null): cursor at "now", nothing fires, no API call.
// Payload: message id, subject, sender, recipients, received time, a short preview, attachment flag and a link.
// The full body and attachments are never fetched.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { throwForProviderStatus } from './shared'
import { parseWindowCursor, pickFresh, startWindowCursor, str, toMs, type WindowCursor } from './window-cursor'

const SELECT = 'id,subject,from,toRecipients,receivedDateTime,bodyPreview,hasAttachments,webLink,conversationId,isRead'

const address = (value: unknown): string => {
  const email = value && typeof value === 'object' ? (value as { emailAddress?: { address?: unknown } }).emailAddress?.address : undefined
  return typeof email === 'string' ? email : ''
}

export function parseOutlookMessages(body: unknown, cursor: WindowCursor) {
  const rows = body && typeof body === 'object' && Array.isArray((body as { value?: unknown }).value) ? (body as { value: Record<string, unknown>[] }).value : []
  return pickFresh(rows, cursor,
    row => toMs(row.receivedDateTime),
    row => (typeof row.id === 'string' ? row.id : null),
    row => ({
      id: row.id, subject: str(row.subject, 500), from: address(row.from),
      to: Array.isArray(row.toRecipients) ? row.toRecipients.map(address).filter(Boolean).slice(0, 50) : [],
      receivedAt: str(row.receivedDateTime), preview: str(row.bodyPreview, 500),
      hasAttachments: row.hasAttachments === true, conversationId: str(row.conversationId, 200), webLink: str(row.webLink, 1000),
    }))
}

export const outlookEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, _config, cursor): Promise<EventTriggerPollResult> {
    const token = String(ctx.auth.accessToken || '')
    if (!token) throw new EventTriggerPollError('auth', 'Outlook credential has no access token', 401)
    if (cursor === null || cursor === undefined) return { events: [], nextCursor: startWindowCursor() }
    const state = parseWindowCursor(cursor)
    const query = [
      `$filter=${encodeURIComponent(`receivedDateTime ge ${new Date(state.since).toISOString()}`)}`,
      `$orderby=${encodeURIComponent('receivedDateTime asc')}`,
      '$top=50',
      `$select=${SELECT}`,
    ].join('&')
    const response = await fetchWithoutRedirects(`https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages?${query}`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      signal: ctx.signal ?? AbortSignal.timeout(20_000),
    })
    const body = await readBoundedJson<unknown>(response)
    throwForProviderStatus('Outlook', response, body)
    const events = parseOutlookMessages(body, state)
    return { events, nextCursor: events.length > 0 ? events[events.length - 1].cursor : state }
  },
}
