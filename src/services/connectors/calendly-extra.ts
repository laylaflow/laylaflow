import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'

/**
 * Calendly extra operations. Uses a personal access token. API: https://developer.calendly.com/
 */
const BASE = 'https://api.calendly.com'

function calendly_extra_token(ctx: ConnectorContext): string {
  return String(ctx.auth.accessToken || ctx.auth.apiKey || '')
}

function calendly_extra_headers(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (token) headers.Authorization = `Bearer ${token}`
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function calendly_extra_error(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  return `Calendly Extra API error ${status}`
}

const calendly_extraConnector: ConnectorDefinition = {
  key: 'calendly_extra',
  name: 'Calendly Extra',
  operations: {
    list_event_types: {
      name: 'List Event Types',
      description: 'List event types in Calendly',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = `${BASE}/event_types`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: calendly_extra_headers(calendly_extra_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: calendly_extra_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Calendly Extra request failed' }
        }
      },
    },
    list_scheduled_events: {
      name: 'List Scheduled Events',
      description: 'List scheduled events',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = `${BASE}/scheduled_events`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: calendly_extra_headers(calendly_extra_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: calendly_extra_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Calendly Extra request failed' }
        }
      },
    },
    get_user: {
      name: 'Get User',
      description: 'Get the current user',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = `${BASE}/users/me`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: calendly_extra_headers(calendly_extra_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: calendly_extra_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Calendly Extra request failed' }
        }
      },
    },
  },
}

export default calendly_extraConnector
