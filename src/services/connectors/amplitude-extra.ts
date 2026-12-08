import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'

/**
 * Amplitude extra analytics operations. Uses an API key. API: https://developers.amplitude.com/
 */
const BASE = 'https://amplitude.com/api/2'

function amplitude_extra_token(ctx: ConnectorContext): string {
  return String(ctx.auth.apiKey || '')
}

function amplitude_extra_headers(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (token) headers['X-API-Key'] = token
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function amplitude_extra_error(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  return `Amplitude Extra API error ${status}`
}

const amplitude_extraConnector: ConnectorDefinition = {
  key: 'amplitude_extra',
  name: 'Amplitude Extra',
  operations: {
    get_user: {
      name: 'Get User',
      description: 'Get a user profile',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = `${BASE}/userprofile`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: amplitude_extra_headers(amplitude_extra_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: amplitude_extra_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Amplitude Extra request failed' }
        }
      },
    },
    list_events: {
      name: 'List Events',
      description: 'List events for a user',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = `${BASE}/useractivity`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: amplitude_extra_headers(amplitude_extra_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: amplitude_extra_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Amplitude Extra request failed' }
        }
      },
    },
  },
}

export default amplitude_extraConnector
