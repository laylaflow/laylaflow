import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * Zoom workflow connector — lets a LaylaFlow workflow create meetings, list
 * past meetings, and get a meeting's recording on the customer's Zoom
 * account (used in #142 — Zoom/Meet call recording → action items, and #122
 * — live cohort class link broadcaster).
 *
 * Auth: Server-to-Server OAuth. The customer creates a Server-to-Server OAuth
 * app in the Zoom Marketplace and stores the credentials (account_id,
 * client_id, client_secret) on the connector credential. The connector
 * exchanges them for an access token on every call. API:
 * https://developers.zoom.us/docs/api/
 *
 * Operations cover the 150-template library's needs: get_user, create_meeting,
 * list_meetings, get_meeting, list_recordings.
 */
const zoomConnector: ConnectorDefinition = {
  key: 'zoom',
  name: 'Zoom',
  operations: {
    get_user: {
      name: 'Get User',
      description: 'Get a Zoom user by user id or email',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = await refreshZoomToken(ctx)
        if (typeof token !== 'string') return token
        const userId = zoomUserId(input)
        if (!userId) return { data: null, error: 'user_id (the Zoom user id or email) is required — Server-to-Server apps have no "me" user' }

        try {
          const response = await fetchWithoutRedirects(`https://api.zoom.us/v2/users/${encodeURIComponent(userId)}`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = (data as Record<string, unknown>)?.message as string
            return { data: null, error: msg || `Zoom API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Zoom request failed' }
        }
      },
    },
    create_meeting: {
      name: 'Create Meeting',
      description: 'Schedule a Zoom meeting. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = await refreshZoomToken(ctx)
        if (typeof token !== 'string') return token
        const userId = zoomUserId(input)
        const topic = String(input.topic || '')
        if (!topic) return { data: null, error: 'topic (the meeting title) is required' }
        if (!userId) return { data: null, error: 'user_id (the Zoom user id or email) is required — Server-to-Server apps have no "me" user' }
        const type = Number(input.type || 2) // 2 = scheduled meeting
        const start_time = String(input.start_time || '')
        const duration = input.duration !== undefined ? Number(input.duration) : 30

        const body: Record<string, unknown> = { topic, type, duration }
        if (start_time) body.start_time = start_time
        if (input.timezone) body.timezone = String(input.timezone)
        if (input.agenda) body.agenda = String(input.agenda)
        if (input.password) body.password = String(input.password)
        const settings: Record<string, unknown> = { host_video: true, participant_video: true, join_before_host: false, mute_upon_entry: true, waiting_room: true }
        if (input.settings && typeof input.settings === 'object') Object.assign(settings, input.settings)
        body.settings = settings

        try {
          const response = await fetchWithoutRedirects(`https://api.zoom.us/v2/users/${encodeURIComponent(userId)}/meetings`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = (data as Record<string, unknown>)?.message as string
            return { data: null, error: msg || `Zoom API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Zoom request failed' }
        }
      },
    },
    list_meetings: {
      name: 'List Meetings',
      description: 'List scheduled meetings for a Zoom user (max 300 per page)',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = await refreshZoomToken(ctx)
        if (typeof token !== 'string') return token
        const userId = zoomUserId(input)
        if (!userId) return { data: null, error: 'user_id (the Zoom user id or email) is required — Server-to-Server apps have no "me" user' }
        const page_size = clampPageSize(input.page_size, { fallback: 30, max: 300 })
        const params = new URLSearchParams({ page_size: String(page_size), type: String(input.type || 'scheduled') })

        try {
          const response = await fetchWithoutRedirects(`https://api.zoom.us/v2/users/${encodeURIComponent(userId)}/meetings?${params.toString()}`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = (data as Record<string, unknown>)?.message as string
            return { data: null, error: msg || `Zoom API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { meetings: (data as Record<string, unknown>).meetings || [], total_records: (data as Record<string, unknown>).total_records } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Zoom request failed' }
        }
      },
    },
    get_meeting: {
      name: 'Get Meeting',
      description: 'Get a single Zoom meeting by id',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = await refreshZoomToken(ctx)
        if (typeof token !== 'string') return token
        const meetingId = String(input.meeting_id || '')
        if (!meetingId) return { data: null, error: 'meeting_id is required' }

        try {
          const response = await fetchWithoutRedirects(`https://api.zoom.us/v2/meetings/${encodeURIComponent(meetingId)}`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = (data as Record<string, unknown>)?.message as string
            return { data: null, error: msg || `Zoom API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Zoom request failed' }
        }
      },
    },
    list_recordings: {
      name: 'List Recordings',
      description: 'List cloud recordings for a Zoom user (max 300 per page)',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = await refreshZoomToken(ctx)
        if (typeof token !== 'string') return token
        const userId = zoomUserId(input)
        if (!userId) return { data: null, error: 'user_id (the Zoom user id or email) is required — Server-to-Server apps have no "me" user' }
        const page_size = clampPageSize(input.page_size, { fallback: 30, max: 300 })
        const params = new URLSearchParams({ page_size: String(page_size) })
        if (input.from) params.set('from', String(input.from))
        if (input.to) params.set('to', String(input.to))

        try {
          const response = await fetchWithoutRedirects(`https://api.zoom.us/v2/users/${encodeURIComponent(userId)}/recordings?${params.toString()}`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = (data as Record<string, unknown>)?.message as string
            return { data: null, error: msg || `Zoom API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { meetings: (data as Record<string, unknown>).meetings || [], total_records: (data as Record<string, unknown>).total_records } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Zoom request failed' }
        }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const token = await refreshZoomToken(ctx)
    if (typeof token !== 'string') return false
    try {
      // Server-to-Server apps have no "me" user, so probe with the user list instead.
      const response = await fetchWithoutRedirects('https://api.zoom.us/v2/users?page_size=1', {
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) {
      recordProbeFailure('zoom', probeError)
      return false
    }
  },
}

/** Server-to-Server OAuth apps act for the whole account and have no "me" user, so a user id or email is always needed. */
function zoomUserId(input: Record<string, unknown>): string {
  return String(input.user_id || input.email || '').trim()
}

/** Exchanges the customer's Server-to-Server OAuth credentials for an access token. */
export async function refreshZoomToken(ctx: ConnectorContext): Promise<string | ConnectorResponse> {
  const accountId = String((ctx.auth as Record<string, unknown>).accountId || (ctx.auth as Record<string, unknown>).account_id || '')
  const clientId = String((ctx.auth as Record<string, unknown>).clientId || (ctx.auth as Record<string, unknown>).client_id || '')
  const clientSecret = String((ctx.auth as Record<string, unknown>).clientSecret || (ctx.auth as Record<string, unknown>).client_secret || '')
  if (!accountId || !clientId || !clientSecret) {
    return { data: null, error: 'Zoom Server-to-Server OAuth credentials are required (accountId, clientId, clientSecret — store them on the credential)' }
  }
  try {
    const response = await fetchWithoutRedirects(`https://zoom.us/oauth/token?grant_type=account_credentials&account_id=${encodeURIComponent(accountId)}`, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`,
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      signal: ctx.signal ?? AbortSignal.timeout(15000),
    })
    const data = await readBoundedJson(response)
    if (!response.ok) {
      const msg = (data as Record<string, unknown>)?.message as string || (data as Record<string, unknown>)?.error as string
      return { data: null, error: msg || `Zoom OAuth error ${response.status}` }
    }
    const accessToken = (data as Record<string, unknown>).access_token
    return typeof accessToken === 'string' ? accessToken : { data: null, error: 'Zoom OAuth did not return an access token' }
  } catch (err) {
    return { data: null, error: err instanceof Error ? err.message : 'Zoom OAuth request failed' }
  }
}

export default zoomConnector
