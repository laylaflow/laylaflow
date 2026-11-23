import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'

/**
 * Crisp extra operations. Uses a website token + auth token. API: https://docs.crisp.chat/
 */
const BASE = 'https://api.crisp.chat/v1'

function crisp_extra_token(ctx: ConnectorContext): string {
  return String(ctx.auth.accessToken || ctx.auth.apiKey || '')
}

function crisp_extra_headers(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (token) headers.Authorization = `Bearer ${token}`
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function crisp_extra_error(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  return `Crisp Extra API error ${status}`
}

const crisp_extraConnector: ConnectorDefinition = {
  key: 'crisp_extra',
  name: 'Crisp Extra',
  operations: {
    list_visitors: {
      name: 'List Visitors',
      description: 'List visitors for a website',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = `${BASE}/website/${String(input.website_id)}/visitors`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: crisp_extra_headers(crisp_extra_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: crisp_extra_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Crisp Extra request failed' }
        }
      },
    },
    get_visitor: {
      name: 'Get Visitor',
      description: 'Get a visitor by id',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = `${BASE}/website/${String(input.website_id)}/visitors/${String(input.visitor_id)}`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: crisp_extra_headers(crisp_extra_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: crisp_extra_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Crisp Extra request failed' }
        }
      },
    },
  },
}

export default crisp_extraConnector
