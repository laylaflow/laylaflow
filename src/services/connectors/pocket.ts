import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'

/**
 * Pocket (Mozilla) bookmark connector. Uses a consumer key + access token. API: https://getpocket.com/developer/docs/v3/
 */
const BASE = 'https://getpocket.com/v3'

function pocket_token(ctx: ConnectorContext): string {
  return String(ctx.auth.accessToken || ctx.auth.apiKey || '')
}

function pocket_headers(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (token) headers.Authorization = `Bearer ${token}`
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function pocket_error(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  return `Pocket API error ${status}`
}

const pocketConnector: ConnectorDefinition = {
  key: 'pocket',
  name: 'Pocket',
  operations: {
    list_items: {
      name: 'List Items',
      description: 'List saved items in Pocket',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = pocket_token(ctx)
        if (!token) return { data: null, error: 'Pocket API key is required' }
        const url = `${BASE}/get`
        try {
          const body = JSON.stringify(input)
          const response = await fetchWithoutRedirects(url, { method: 'POST', headers: pocket_headers(token, true), body, signal: ctx.signal ?? AbortSignal.timeout(30000) })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: pocket_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Pocket request failed' }
        }
      },
    },
    add_item: {
      name: 'Add Item',
      description: 'Add a URL to Pocket. Writes data.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = pocket_token(ctx)
        if (!token) return { data: null, error: 'Pocket API key is required' }
        const url = `${BASE}/add`
        try {
          const body = JSON.stringify(input)
          const response = await fetchWithoutRedirects(url, { method: 'POST', headers: pocket_headers(token, true), body, signal: ctx.signal ?? AbortSignal.timeout(30000) })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: pocket_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Pocket request failed' }
        }
      },
    },
  },
}

export default pocketConnector
