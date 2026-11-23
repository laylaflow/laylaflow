import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'

/**
 * When I Work scheduling connector. Uses an OAuth access token. API: https://dev.wheniwork.com/
 */
const BASE = 'https://api.wheniwork.com/2'

function when_i_work_token(ctx: ConnectorContext): string {
  return String(ctx.auth.accessToken || ctx.auth.apiKey || '')
}

function when_i_work_headers(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (token) headers.Authorization = `Bearer ${token}`
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function when_i_work_error(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  return `When I Work API error ${status}`
}

const when_i_workConnector: ConnectorDefinition = {
  key: 'when_i_work',
  name: 'When I Work',
  operations: {
    list_users: {
      name: 'List Users',
      description: 'List users in When I Work',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = `${BASE}/users`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: when_i_work_headers(when_i_work_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: when_i_work_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'When I Work request failed' }
        }
      },
    },
    list_shifts: {
      name: 'List Shifts',
      description: 'List shifts',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = `${BASE}/shifts`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: when_i_work_headers(when_i_work_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: when_i_work_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'When I Work request failed' }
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
            headers: when_i_work_headers(when_i_work_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: when_i_work_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'When I Work request failed' }
        }
      },
    },
  },
}

export default when_i_workConnector
