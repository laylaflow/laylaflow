import { fetchToPublicHost } from './http-client'
import { recordProbeFailure } from './probe-diagnostics'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'

/**
 * Deputy workforce management connector. Uses an OAuth access token. Base URL is the user Deputy instance.
 */
const BASE = '' // User-provided base URL

function deputy_token(ctx: ConnectorContext): string {
  return String(ctx.auth.accessToken || ctx.auth.apiKey || '')
}

function deputy_headers(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (token) headers.Authorization = `Bearer ${token}`
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function deputy_error(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  return `Deputy API error ${status}`
}

const deputyConnector: ConnectorDefinition = {
  key: 'deputy',
  name: 'Deputy',
  operations: {
    list_employees: {
      name: 'List Employees',
      description: 'List employees in Deputy',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const baseUrl = String((ctx.auth as Record<string, unknown>).baseUrl || input.baseUrl || '')
        if (!baseUrl) return { data: null, error: 'Deputy base URL is required' }
        const url = `${baseUrl}/api/v1/employees`
        try {
          const response = await fetchToPublicHost(url, {
            method: 'GET',
            headers: deputy_headers(deputy_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: deputy_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Deputy request failed' }
        }
      },
    },
    get_employee: {
      name: 'Get Employee',
      description: 'Get an employee by id',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const baseUrl = String((ctx.auth as Record<string, unknown>).baseUrl || input.baseUrl || '')
        if (!baseUrl) return { data: null, error: 'Deputy base URL is required' }
        const url = `${baseUrl}/api/v1/employees/${String(input.employee_id)}`
        try {
          const response = await fetchToPublicHost(url, {
            method: 'GET',
            headers: deputy_headers(deputy_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: deputy_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Deputy request failed' }
        }
      },
    },
    list_timesheets: {
      name: 'List Timesheets',
      description: 'List timesheets',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const baseUrl = String((ctx.auth as Record<string, unknown>).baseUrl || input.baseUrl || '')
        if (!baseUrl) return { data: null, error: 'Deputy base URL is required' }
        const url = `${baseUrl}/api/v1/timesheets`
        try {
          const response = await fetchToPublicHost(url, {
            method: 'GET',
            headers: deputy_headers(deputy_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: deputy_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Deputy request failed' }
        }
      },
    },
  },

  // Reuses the module's own read-only `list_employees` call, so endpoint and auth stay in one place.
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    try {
      const result = await deputyConnector.operations.list_employees.execute(ctx, {})
      if (result.error) { recordProbeFailure('deputy', result.error); return false }
      return true
    } catch (probeError) { recordProbeFailure('deputy', probeError); return false }
  },
}

export default deputyConnector
