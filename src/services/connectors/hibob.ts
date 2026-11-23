import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'

/**
 * Bob (HiBob) HR connector — uses a service account token. API: https://developer.hibob.com/
 */
const BASE = 'https://api.hibob.com/v1'

function hibob_token(ctx: ConnectorContext): string {
  return String(ctx.auth.accessToken || ctx.auth.apiKey || '')
}

function hibob_headers(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (token) headers.Authorization = `Bearer ${token}`
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function hibob_error(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  return `Bob (HiBob) API error ${status}`
}

const hibobConnector: ConnectorDefinition = {
  key: 'hibob',
  name: 'Bob (HiBob)',
  operations: {
    list_employees: {
      name: 'List Employees',
      description: 'List employees in Bob',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = hibob_token(ctx)
        if (!token) return { data: null, error: 'Bob (HiBob) API key is required' }
        const url = `${BASE}/people`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: hibob_headers(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: hibob_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Bob (HiBob) request failed' }
        }
      },
    },
    get_employee: {
      name: 'Get Employee',
      description: 'Get details of a specific employee',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = hibob_token(ctx)
        if (!token) return { data: null, error: 'Bob (HiBob) API key is required' }
        const url = `${BASE}/people/${String(input.id)}`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: hibob_headers(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: hibob_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Bob (HiBob) request failed' }
        }
      },
    },
    create_employee: {
      name: 'Create Employee',
      description: 'Create a new employee. Writes data.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = hibob_token(ctx)
        if (!token) return { data: null, error: 'Bob (HiBob) API key is required' }
        const url = `${BASE}/people`
        try {
          const body = JSON.stringify(input)
          const response = await fetchWithoutRedirects(url, {
            method: 'POST',
            headers: hibob_headers(token, true),
            body,
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: hibob_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Bob (HiBob) request failed' }
        }
      },
    },
  },
}

export default hibobConnector
