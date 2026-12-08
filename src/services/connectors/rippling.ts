import { fetchWithoutRedirects } from './http-client'
import { recordProbeFailure } from './probe-diagnostics'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'

/**
 * Rippling HR connector — uses an OAuth access token. API: https://developer.rippling.com/
 */
const BASE = 'https://api.rippling.com'

function rippling_token(ctx: ConnectorContext): string {
  return String(ctx.auth.accessToken || ctx.auth.apiKey || '')
}

function rippling_headers(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (token) headers.Authorization = `Bearer ${token}`
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function rippling_error(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  return `Rippling API error ${status}`
}

const ripplingConnector: ConnectorDefinition = {
  key: 'rippling',
  name: 'Rippling',
  operations: {
    list_employees: {
      name: 'List Employees',
      description: 'List employees in Rippling',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = rippling_token(ctx)
        if (!token) return { data: null, error: 'Rippling API key is required' }
        const url = `${BASE}/api/v1/employees`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: rippling_headers(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: rippling_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Rippling request failed' }
        }
      },
    },
    get_employee: {
      name: 'Get Employee',
      description: 'Get details of a specific employee',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = rippling_token(ctx)
        if (!token) return { data: null, error: 'Rippling API key is required' }
        const url = `${BASE}/api/v1/employees/${String(input.id)}`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: rippling_headers(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: rippling_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Rippling request failed' }
        }
      },
    },
    list_departments: {
      name: 'List Departments',
      description: 'List departments',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = rippling_token(ctx)
        if (!token) return { data: null, error: 'Rippling API key is required' }
        const url = `${BASE}/api/v1/departments`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: rippling_headers(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: rippling_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Rippling request failed' }
        }
      },
    },
  },

  // Reuses the module's own read-only `list_employees` call, so endpoint and auth stay in one place.
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    try {
      const result = await ripplingConnector.operations.list_employees.execute(ctx, {})
      if (result.error) { recordProbeFailure('rippling', result.error); return false }
      return true
    } catch (probeError) { recordProbeFailure('rippling', probeError); return false }
  },
}

export default ripplingConnector
