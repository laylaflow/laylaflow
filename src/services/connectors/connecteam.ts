import { fetchWithoutRedirects } from './http-client'
import { recordProbeFailure } from './probe-diagnostics'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'

/**
 * Connecteam workforce management connector. Uses an API token. API: https://connecteam.com/api/
 */
const BASE = 'https://api.connecteam.com/api/v1'

function connecteam_token(ctx: ConnectorContext): string {
  return String(ctx.auth.accessToken || ctx.auth.apiKey || '')
}

function connecteam_headers(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (token) headers.Authorization = `Bearer ${token}`
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function connecteam_error(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  return `Connecteam API error ${status}`
}

const connecteamConnector: ConnectorDefinition = {
  key: 'connecteam',
  name: 'Connecteam',
  operations: {
    list_users: {
      name: 'List Users',
      description: 'List users in Connecteam',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = `${BASE}/users`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: connecteam_headers(connecteam_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: connecteam_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Connecteam request failed' }
        }
      },
    },
    get_user: {
      name: 'Get User',
      description: 'Get a user by id',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = `${BASE}/users/${String(input.user_id)}`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: connecteam_headers(connecteam_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: connecteam_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Connecteam request failed' }
        }
      },
    },
    list_schedules: {
      name: 'List Schedules',
      description: 'List schedules',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = `${BASE}/schedules`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: connecteam_headers(connecteam_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: connecteam_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Connecteam request failed' }
        }
      },
    },
  },

  // Reuses the module's own read-only `list_users` call, so endpoint and auth stay in one place.
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    try {
      const result = await connecteamConnector.operations.list_users.execute(ctx, {})
      if (result.error) { recordProbeFailure('connecteam', result.error); return false }
      return true
    } catch (probeError) { recordProbeFailure('connecteam', probeError); return false }
  },
}

export default connecteamConnector
