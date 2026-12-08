import { fetchWithoutRedirects } from './http-client'
import { recordProbeFailure } from './probe-diagnostics'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'

/**
 * Pinterest connector — uses an access token. API: https://developers.pinterest.com/docs/api/v5/
 */
const BASE = 'https://api.pinterest.com/v5'

function pinterest_token(ctx: ConnectorContext): string {
  return String(ctx.auth.accessToken || ctx.auth.apiKey || '')
}

function pinterest_headers(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (token) headers.Authorization = `Bearer ${token}`
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function pinterest_error(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  return `Pinterest API error ${status}`
}

const pinterestConnector: ConnectorDefinition = {
  key: 'pinterest',
  name: 'Pinterest',
  operations: {
    list_boards: {
      name: 'List Boards',
      description: 'List boards for the authenticated user',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = pinterest_token(ctx)
        if (!token) return { data: null, error: 'Pinterest API key is required' }
        const url = `${BASE}/boards`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: pinterest_headers(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: pinterest_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Pinterest request failed' }
        }
      },
    },
    create_pin: {
      name: 'Create Pin',
      description: 'Create a new pin on a board. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = pinterest_token(ctx)
        if (!token) return { data: null, error: 'Pinterest API key is required' }
        const url = `${BASE}/pins`
        try {
          const body = JSON.stringify(input)
          const response = await fetchWithoutRedirects(url, {
            method: 'POST',
            headers: pinterest_headers(token, true),
            body,
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: pinterest_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Pinterest request failed' }
        }
      },
    },
    get_pin: {
      name: 'Get Pin',
      description: 'Get details of a specific pin',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = pinterest_token(ctx)
        if (!token) return { data: null, error: 'Pinterest API key is required' }
        const url = `${BASE}/pins/${String(input.pin_id)}`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: pinterest_headers(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: pinterest_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Pinterest request failed' }
        }
      },
    },
  },

  // Reuses the module's own read-only `list_boards` call, so endpoint and auth stay in one place.
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    try {
      const result = await pinterestConnector.operations.list_boards.execute(ctx, {})
      if (result.error) { recordProbeFailure('pinterest', result.error); return false }
      return true
    } catch (probeError) { recordProbeFailure('pinterest', probeError); return false }
  },
}

export default pinterestConnector
