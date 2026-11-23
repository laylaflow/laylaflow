import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'

/**
 * Supabase extra operations. Uses an API key. Base URL is the user Supabase project URL.
 */
const BASE = '' // User-provided base URL

function supabase_extra_token(ctx: ConnectorContext): string {
  return String(ctx.auth.apiKey || '')
}

function supabase_extra_headers(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (token) headers['X-API-Key'] = token
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function supabase_extra_error(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  return `Supabase Extra API error ${status}`
}

const supabase_extraConnector: ConnectorDefinition = {
  key: 'supabase_extra',
  name: 'Supabase Extra',
  operations: {
    list_tables: {
      name: 'List Tables',
      description: 'List tables via PostgREST',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const baseUrl = String((ctx.auth as Record<string, unknown>).baseUrl || input.baseUrl || '')
        if (!baseUrl) return { data: null, error: 'Supabase Extra base URL is required' }
        const url = `${baseUrl}/rest/v1/`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: supabase_extra_headers(supabase_extra_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: supabase_extra_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Supabase Extra request failed' }
        }
      },
    },
    get_rows: {
      name: 'Get Rows',
      description: 'Get rows from a table',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const baseUrl = String((ctx.auth as Record<string, unknown>).baseUrl || input.baseUrl || '')
        if (!baseUrl) return { data: null, error: 'Supabase Extra base URL is required' }
        const url = `${baseUrl}/rest/v1/${String(input.table_name)}`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: supabase_extra_headers(supabase_extra_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: supabase_extra_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Supabase Extra request failed' }
        }
      },
    },
  },
}

export default supabase_extraConnector
