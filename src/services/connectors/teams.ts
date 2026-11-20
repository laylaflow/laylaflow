import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * Microsoft Teams connector — uses Graph API with a bot/access token (Bearer).
 * The token can be a delegated user token or an application token obtained via
 * the client-credentials flow. The caller stores it in the credential's
 * accessToken field after OAuth or the api_key field for a manual app token.
 * API: https://learn.microsoft.com/en-us/graph/api/overview
 */
const teamsConnector: ConnectorDefinition = {
  key: 'teams',
  name: 'Microsoft Teams',
  operations: {
    list_teams: {
      name: 'List Teams',
      description: 'List the Microsoft Teams teams the credential can see',
      async execute(ctx: ConnectorContext): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'Microsoft Graph access token is required' }
        try {
          const response = await fetchWithoutRedirects('https://graph.microsoft.com/v1.0/teams', {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          const errors = (data as Record<string, unknown>)?.error; const errMsg = typeof errors === 'object' && errors !== null ? String((errors as Record<string, unknown>).message || '') : ''; if (!response.ok) return { data, error: errMsg || `Microsoft Graph error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { teams: (data as Record<string, unknown>).value || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Microsoft Teams request failed' } }
      },
    },
    list_channels: {
      name: 'List Channels',
      description: 'List channels in a Microsoft Teams team',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'Microsoft Graph access token is required' }
        const teamId = String(input.team_id || '')
        if (!teamId) return { data: null, error: 'team_id is required' }
        try {
          const response = await fetchWithoutRedirects(`https://graph.microsoft.com/v1.0/teams/${teamId}/channels`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          const errors = (data as Record<string, unknown>)?.error; const errMsg = typeof errors === 'object' && errors !== null ? String((errors as Record<string, unknown>).message || '') : ''; if (!response.ok) return { data, error: errMsg || `Microsoft Graph error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { channels: (data as Record<string, unknown>).value || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Microsoft Teams request failed' } }
      },
    },
    send_message: {
      name: 'Send Message',
      description: 'Post a message to a Teams channel. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'Microsoft Graph access token is required' }
        const teamId = String(input.team_id || '')
        if (!teamId) return { data: null, error: 'team_id is required' }
        const channelId = String(input.channel_id || '')
        if (!channelId) return { data: null, error: 'channel_id is required' }
        const body = String(input.body || '')
        if (!body) return { data: null, error: 'body is required' }
        const payload: Record<string, unknown> = { body: { content: body, contentType: 'text' } }
        if (input.subject) payload.subject = String(input.subject)
        try {
          const response = await fetchWithoutRedirects(`https://graph.microsoft.com/v1.0/teams/${teamId}/channels/${channelId}/messages`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(payload),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          const errors = (data as Record<string, unknown>)?.error; const errMsg = typeof errors === 'object' && errors !== null ? String((errors as Record<string, unknown>).message || '') : ''; if (!response.ok) return { data, error: errMsg || `Microsoft Graph error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { id: (data as Record<string, unknown>).id, message: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Microsoft Teams request failed' } }
      },
    },
    list_messages: {
      name: 'List Messages',
      description: 'List recent messages from a Teams channel',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'Microsoft Graph access token is required' }
        const teamId = String(input.team_id || '')
        if (!teamId) return { data: null, error: 'team_id is required' }
        const channelId = String(input.channel_id || '')
        if (!channelId) return { data: null, error: 'channel_id is required' }
        const limit = clampPageSize(input.limit, { fallback: 25, max: 50 })
        try {
          const response = await fetchWithoutRedirects(`https://graph.microsoft.com/v1.0/teams/${teamId}/channels/${channelId}/messages?$top=${limit}`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          const errors = (data as Record<string, unknown>)?.error; const errMsg = typeof errors === 'object' && errors !== null ? String((errors as Record<string, unknown>).message || '') : ''; if (!response.ok) return { data, error: errMsg || `Microsoft Graph error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { messages: (data as Record<string, unknown>).value || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Microsoft Teams request failed' } }
      },
    },
    create_online_meeting: {
      name: 'Create Online Meeting',
      description: 'Create a Teams online meeting on behalf of a user. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'Microsoft Graph access token is required' }
        const userId = String(input.user_id || 'me')
        const subject = String(input.subject || '')
        if (!subject) return { data: null, error: 'subject is required' }
        const start = String(input.start || '')
        if (!start) return { data: null, error: 'start (ISO 8601) is required' }
        const end = String(input.end || '')
        if (!end) return { data: null, error: 'end (ISO 8601) is required' }
        const payload = {
          subject,
          start: { dateTime: start, timeZone: String(input.timezone || 'UTC') },
          end: { dateTime: end, timeZone: String(input.timezone || 'UTC') },
          isOnlineMeeting: true,
          onlineMeetingProvider: 'teamsForBusiness',
        }
        try {
          const response = await fetchWithoutRedirects(`https://graph.microsoft.com/v1.0/users/${userId}/events`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(payload),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          const errors = (data as Record<string, unknown>)?.error as Record<string, unknown> | undefined; const errMsg = errors && typeof errors.message === 'string' ? errors.message : ''; if (!response.ok) return { data, error: errMsg || `Microsoft Graph error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          const onlineMeeting = (data as Record<string, unknown>).onlineMeeting as Record<string, unknown> | undefined
          return { data: { id: (data as Record<string, unknown>).id, joinUrl: onlineMeeting?.joinUrl as string | undefined, meeting: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Microsoft Teams request failed' } }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const token = String(ctx.auth.accessToken || ctx.auth.apiKey || '')
    if (!token) return false
    try {
      const response = await fetchWithoutRedirects('https://graph.microsoft.com/v1.0/teams', {
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) { recordProbeFailure('teams', probeError); return false }
  },
}

export default teamsConnector
