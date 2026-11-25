import { fetchWithoutRedirects } from './http-client'
import { recordProbeFailure } from './probe-diagnostics'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'

/**
 * Google Meet connector. Uses a Google OAuth access token. API: https://developers.google.com/meet/api/
 */
const BASE = 'https://meet.googleapis.com/v2'

function google_meet_token(ctx: ConnectorContext): string {
  return String(ctx.auth.accessToken || ctx.auth.apiKey || '')
}

function google_meet_headers(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (token) headers.Authorization = `Bearer ${token}`
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function google_meet_error(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  return `Google Meet API error ${status}`
}

const google_meetConnector: ConnectorDefinition = {
  key: 'google_meet',
  name: 'Google Meet',
  operations: {
    list_conferences: {
      name: 'List Conferences',
      description: 'List conferences for the user',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = google_meet_token(ctx)
        if (!token) return { data: null, error: 'Google Meet API key is required' }
        const url = `${BASE}/conferences`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: google_meet_headers(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: google_meet_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Google Meet request failed' }
        }
      },
    },
    get_conference: {
      name: 'Get Conference',
      description: 'Get a conference by id',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = google_meet_token(ctx)
        if (!token) return { data: null, error: 'Google Meet API key is required' }
        const url = `${BASE}/conferences/${String(input.conference_id)}`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: google_meet_headers(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: google_meet_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Google Meet request failed' }
        }
      },
    },
  },

  // Reuses the module's own read-only `list_conferences` call, so endpoint and auth stay in one place.
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    try {
      const result = await google_meetConnector.operations.list_conferences.execute(ctx, {})
      if (result.error) { recordProbeFailure('google_meet', result.error); return false }
      return true
    } catch (probeError) { recordProbeFailure('google_meet', probeError); return false }
  },
}

export default google_meetConnector
