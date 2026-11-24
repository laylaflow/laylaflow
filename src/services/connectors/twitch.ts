import { fetchWithoutRedirects } from './http-client'
import { recordProbeFailure } from './probe-diagnostics'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'

/**
 * Twitch streaming connector. Uses an OAuth access token. API: https://dev.twitch.tv/docs/api/
 */
const BASE = 'https://api.twitch.tv/helix'

function twitch_token(ctx: ConnectorContext): string {
  return String(ctx.auth.accessToken || ctx.auth.apiKey || '')
}

function twitch_headers(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (token) headers.Authorization = `Bearer ${token}`
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function twitch_error(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  return `Twitch API error ${status}`
}

const twitchConnector: ConnectorDefinition = {
  key: 'twitch',
  name: 'Twitch',
  operations: {
    get_user: {
      name: 'Get User',
      description: 'Get the authenticated user profile',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = twitch_token(ctx)
        if (!token) return { data: null, error: 'Twitch API key is required' }
        const url = `${BASE}/users`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: twitch_headers(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: twitch_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Twitch request failed' }
        }
      },
    },
    list_streams: {
      name: 'List Streams',
      description: 'List live streams',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = twitch_token(ctx)
        if (!token) return { data: null, error: 'Twitch API key is required' }
        const url = `${BASE}/streams`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: twitch_headers(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: twitch_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Twitch request failed' }
        }
      },
    },
    list_followers: {
      name: 'List Followers',
      description: 'List followers for a channel',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = twitch_token(ctx)
        if (!token) return { data: null, error: 'Twitch API key is required' }
        const url = `${BASE}/users/follows`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: twitch_headers(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: twitch_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Twitch request failed' }
        }
      },
    },
  },

  // Reuses the module's own read-only `get_user` call, so endpoint and auth stay in one place.
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    try {
      const result = await twitchConnector.operations.get_user.execute(ctx, {})
      if (result.error) { recordProbeFailure('twitch', result.error); return false }
      return true
    } catch (probeError) { recordProbeFailure('twitch', probeError); return false }
  },
}

export default twitchConnector
