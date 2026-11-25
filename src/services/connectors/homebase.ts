import { fetchWithoutRedirects } from './http-client'
import { recordProbeFailure } from './probe-diagnostics'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'

/**
 * Homebase scheduling and time tracking connector. Uses an API token. API: https://joinhomebase.com/api/
 */
const BASE = 'https://app.joinhomebase.com/api/v1'

function homebase_token(ctx: ConnectorContext): string {
  return String(ctx.auth.accessToken || ctx.auth.apiKey || '')
}

function homebase_headers(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (token) headers.Authorization = `Bearer ${token}`
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function homebase_error(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  return `Homebase API error ${status}`
}

const homebaseConnector: ConnectorDefinition = {
  key: 'homebase',
  name: 'Homebase',
  operations: {
    list_employees: {
      name: 'List Employees',
      description: 'List employees in Homebase',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = `${BASE}/employees`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: homebase_headers(homebase_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: homebase_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Homebase request failed' }
        }
      },
    },
    list_timesheets: {
      name: 'List Timesheets',
      description: 'List timesheets',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = `${BASE}/timesheets`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: homebase_headers(homebase_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: homebase_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Homebase request failed' }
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
            headers: homebase_headers(homebase_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: homebase_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Homebase request failed' }
        }
      },
    },
  },

  // Reuses the module's own read-only `list_employees` call, so endpoint and auth stay in one place.
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    try {
      const result = await homebaseConnector.operations.list_employees.execute(ctx, {})
      if (result.error) { recordProbeFailure('homebase', result.error); return false }
      return true
    } catch (probeError) { recordProbeFailure('homebase', probeError); return false }
  },
}

export default homebaseConnector
