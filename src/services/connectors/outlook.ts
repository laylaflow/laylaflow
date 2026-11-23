import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * Microsoft Outlook connector — Microsoft 365 mail and calendar through the
 * Graph API with a delegated OAuth2 access token (outlook provider adds
 * offline_access so the platform's generic refresh route can renew it).
 * API: https://learn.microsoft.com/en-us/graph/api/resources/mail-api-overview
 */
const GRAPH = 'https://graph.microsoft.com/v1.0'

function graphError(data: unknown, status: number): string {
  const err = (data as Record<string, unknown> | null)?.error
  const message = typeof err === 'object' && err !== null ? String((err as Record<string, unknown>).message || '') : ''
  return message || `Microsoft Graph error ${status}`
}

const outlookConnector: ConnectorDefinition = {
  key: 'outlook',
  name: 'Microsoft Outlook',
  operations: {
    send_mail: {
      name: 'Send Mail',
      description: 'Send an email from the signed-in user\'s mailbox. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || '')
        if (!token) return { data: null, error: 'Microsoft Graph access token is required' }
        const to = Array.isArray(input.to) ? (input.to as unknown[]).map(String).filter(Boolean) : (input.to ? [String(input.to)] : [])
        if (to.length === 0) return { data: null, error: 'to (one or more email addresses) is required' }
        const subject = String(input.subject || '')
        if (!subject) return { data: null, error: 'subject is required' }
        const body = String(input.body || '')
        if (!body) return { data: null, error: 'body is required' }
        const message: Record<string, unknown> = {
          subject,
          body: { contentType: String(input.body_type || 'HTML') === 'Text' ? 'Text' : 'HTML', content: body },
          toRecipients: to.map(address => ({ emailAddress: { address } })),
        }
        if (Array.isArray(input.cc)) message.ccRecipients = (input.cc as unknown[]).filter(Boolean).map(address => ({ emailAddress: { address: String(address) } }))
        if (Array.isArray(input.bcc)) message.bccRecipients = (input.bcc as unknown[]).filter(Boolean).map(address => ({ emailAddress: { address: String(address) } }))
        try {
          const response = await fetchWithoutRedirects(`${GRAPH}/me/sendMail`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ message, saveToSentItems: input.save_to_sent_items === undefined ? true : Boolean(input.save_to_sent_items) }),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: graphError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { sent: true } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Outlook send mail failed' } }
      },
    },
    list_messages: {
      name: 'List Messages',
      description: 'List recent messages from the signed-in user\'s mailbox',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || '')
        if (!token) return { data: null, error: 'Microsoft Graph access token is required' }
        const top = clampPageSize(input.limit, { fallback: 25, max: 50 })
        const folder = String(input.folder || 'inbox')
        try {
          const response = await fetchWithoutRedirects(`${GRAPH}/me/mailFolders/${encodeURIComponent(folder)}/messages?$top=${top}&$select=id,subject,from,receivedDateTime,isRead,bodyPreview`, {
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: graphError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { messages: (data as Record<string, unknown>).value || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Outlook list messages failed' } }
      },
    },
    get_message: {
      name: 'Get Message',
      description: 'Get a single message by id, including its body',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || '')
        if (!token) return { data: null, error: 'Microsoft Graph access token is required' }
        const messageId = String(input.message_id || '')
        if (!messageId) return { data: null, error: 'message_id is required' }
        try {
          const response = await fetchWithoutRedirects(`${GRAPH}/me/messages/${encodeURIComponent(messageId)}?$select=id,subject,from,toRecipients,receivedDateTime,isRead,body`, {
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: graphError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { message: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Outlook get message failed' } }
      },
    },
    list_events: {
      name: 'List Events',
      description: 'List upcoming calendar events for the signed-in user',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || '')
        if (!token) return { data: null, error: 'Microsoft Graph access token is required' }
        const top = clampPageSize(input.limit, { fallback: 25, max: 50 })
        try {
          const response = await fetchWithoutRedirects(`${GRAPH}/me/events?$top=${top}&$orderby=start/dateTime&$select=id,subject,start,end,location,attendees,onlineMeeting,bodyPreview`, {
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: graphError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { events: (data as Record<string, unknown>).value || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Outlook list events failed' } }
      },
    },
    create_event: {
      name: 'Create Event',
      description: 'Create a calendar event, optionally inviting attendees and adding a Teams meeting. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || '')
        if (!token) return { data: null, error: 'Microsoft Graph access token is required' }
        const subject = String(input.subject || '')
        if (!subject) return { data: null, error: 'subject is required' }
        const start = String(input.start || '')
        if (!start) return { data: null, error: 'start (ISO 8601, e.g. 2026-01-15T14:00:00) is required' }
        const end = String(input.end || '')
        if (!end) return { data: null, error: 'end (ISO 8601) is required' }
        const timeZone = String(input.timezone || 'UTC')
        const event: Record<string, unknown> = {
          subject,
          start: { dateTime: start, timeZone },
          end: { dateTime: end, timeZone },
          isOnlineMeeting: Boolean(input.teams_meeting),
        }
        if (input.location) event.location = { displayName: String(input.location) }
        if (Array.isArray(input.attendees)) {
          event.attendees = (input.attendees as unknown[]).filter(Boolean).map(address => ({ emailAddress: { address: String(address) }, type: 'required' }))
        }
        if (input.body) event.body = { contentType: 'HTML', content: String(input.body) }
        try {
          const response = await fetchWithoutRedirects(`${GRAPH}/me/events`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify(event),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: graphError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          const created = data as Record<string, unknown>
          return { data: { eventId: created.id, onlineMeeting: created.onlineMeeting ?? null } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Outlook create event failed' } }
      },
    },
  },

  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const token = String(ctx.auth.accessToken || '')
    if (!token) return false
    try {
      const response = await fetchWithoutRedirects(`${GRAPH}/me?$select=id`, {
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) { recordProbeFailure('outlook', probeError); return false }
  },
}

export default outlookConnector
