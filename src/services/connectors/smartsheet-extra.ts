import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'

/**
 * Smartsheet extra operations connector. Uses an access token. API: https://developers.smartsheet.com/
 */
const BASE = 'https://api.smartsheet.com/2.0'

function smartsheet_extra_token(ctx: ConnectorContext): string {
  return String(ctx.auth.accessToken || ctx.auth.apiKey || '')
}

function smartsheet_extra_headers(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (token) headers.Authorization = `Bearer ${token}`
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function smartsheet_extra_error(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  return `Smartsheet Extra API error ${status}`
}

const smartsheet_extraConnector: ConnectorDefinition = {
  key: 'smartsheet_extra',
  name: 'Smartsheet Extra',
  operations: {
    list_sheets: {
      name: 'List Sheets',
      description: 'List sheets in Smartsheet',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = `${BASE}/sheets`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: smartsheet_extra_headers(smartsheet_extra_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: smartsheet_extra_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Smartsheet Extra request failed' }
        }
      },
    },
    get_sheet: {
      name: 'Get Sheet',
      description: 'Get a sheet by id',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = `${BASE}/sheets/${String(input.sheet_id)}`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: smartsheet_extra_headers(smartsheet_extra_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: smartsheet_extra_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Smartsheet Extra request failed' }
        }
      },
    },
    list_workspaces: {
      name: 'List Workspaces',
      description: 'List workspaces',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = `${BASE}/workspaces`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: smartsheet_extra_headers(smartsheet_extra_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: smartsheet_extra_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Smartsheet Extra request failed' }
        }
      },
    },
  },
}

export default smartsheet_extraConnector
