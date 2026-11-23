import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'

/**
 * Monday.com extra operations. Uses an API token. API: https://developer.monday.com/api-reference/
 */
const BASE = 'https://api.monday.com/v2'

function monday_extra_token(ctx: ConnectorContext): string {
  return String(ctx.auth.apiKey || '')
}

function monday_extra_headers(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (token) headers['X-API-Key'] = token
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function monday_extra_error(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  return `Monday.com Extra API error ${status}`
}

const monday_extraConnector: ConnectorDefinition = {
  key: 'monday_extra',
  name: 'Monday.com Extra',
  operations: {
    get_boards: {
      name: 'Get Boards',
      description: 'Query boards via GraphQL',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = `${BASE}/`
        try {
          const body = JSON.stringify(input.body || input)
          const response = await fetchWithoutRedirects(url, {
            method: 'POST',
            headers: monday_extra_headers(monday_extra_token(ctx), true),
            body,
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: monday_extra_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Monday.com Extra request failed' }
        }
      },
    },
    get_items: {
      name: 'Get Items',
      description: 'Query items via GraphQL',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = `${BASE}/`
        try {
          const body = JSON.stringify(input.body || input)
          const response = await fetchWithoutRedirects(url, {
            method: 'POST',
            headers: monday_extra_headers(monday_extra_token(ctx), true),
            body,
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: monday_extra_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Monday.com Extra request failed' }
        }
      },
    },
  },
}

export default monday_extraConnector
