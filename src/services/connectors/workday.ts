import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'

/**
 * Workday HR connector. Uses an OAuth access token. Base URL is the user Workday tenant URL.
 */
const BASE = '' // User-provided base URL

function workday_token(ctx: ConnectorContext): string {
  return String(ctx.auth.accessToken || ctx.auth.apiKey || '')
}

function workday_headers(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (token) headers.Authorization = `Bearer ${token}`
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function workday_error(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  return `Workday API error ${status}`
}

const workdayConnector: ConnectorDefinition = {
  key: 'workday',
  name: 'Workday',
  operations: {
    list_workers: {
      name: 'List Workers',
      description: 'List workers in Workday',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = workday_token(ctx)
        if (!token) return { data: null, error: 'Workday API key is required' }
        const baseUrl = String((ctx.auth as Record<string, unknown>).baseUrl || input.baseUrl || '')
        if (!baseUrl) return { data: null, error: 'Workday base URL is required' }
        const url = `${baseUrl}/ccx/api/wdt/v1/${String(input.tenant)}/workers`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: workday_headers(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: workday_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Workday request failed' }
        }
      },
    },
    get_worker: {
      name: 'Get Worker',
      description: 'Get a worker by id',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = workday_token(ctx)
        if (!token) return { data: null, error: 'Workday API key is required' }
        const baseUrl = String((ctx.auth as Record<string, unknown>).baseUrl || input.baseUrl || '')
        if (!baseUrl) return { data: null, error: 'Workday base URL is required' }
        const url = `${baseUrl}/ccx/api/wdt/v1/${String(input.tenant)}/workers/${String(input.worker_id)}`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: workday_headers(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: workday_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Workday request failed' }
        }
      },
    },
  },
}

export default workdayConnector
