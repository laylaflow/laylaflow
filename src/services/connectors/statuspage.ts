import { fetchWithoutRedirects } from './http-client'
import { recordProbeFailure } from './probe-diagnostics'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'

/**
 * Statuspage (Atlassian) connector. Uses an API key. API: https://developer.statuspage.io/
 */
const BASE = 'https://api.statuspage.io/v1'

function statuspage_token(ctx: ConnectorContext): string {
  return String(ctx.auth.apiKey || '')
}

function statuspage_headers(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (token) headers['X-API-Key'] = token
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function statuspage_error(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  return `Statuspage API error ${status}`
}

const statuspageConnector: ConnectorDefinition = {
  key: 'statuspage',
  name: 'Statuspage',
  operations: {
    list_pages: {
      name: 'List Pages',
      description: 'List status pages',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = statuspage_token(ctx)
        if (!token) return { data: null, error: 'Statuspage API key is required' }
        const url = `${BASE}/pages`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: statuspage_headers(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: statuspage_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Statuspage request failed' }
        }
      },
    },
    get_page: {
      name: 'Get Page',
      description: 'Get a status page by id',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = statuspage_token(ctx)
        if (!token) return { data: null, error: 'Statuspage API key is required' }
        const url = `${BASE}/pages/${String(input.page_id)}`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: statuspage_headers(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: statuspage_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Statuspage request failed' }
        }
      },
    },
    list_incidents: {
      name: 'List Incidents',
      description: 'List incidents for a page',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = statuspage_token(ctx)
        if (!token) return { data: null, error: 'Statuspage API key is required' }
        const url = `${BASE}/pages/${String(input.page_id)}/incidents`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: statuspage_headers(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: statuspage_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Statuspage request failed' }
        }
      },
    },
    create_incident: {
      name: 'Create Incident',
      description: 'Create a new incident. Writes data.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = statuspage_token(ctx)
        if (!token) return { data: null, error: 'Statuspage API key is required' }
        const url = `${BASE}/pages/${String(input.page_id)}/incidents`
        try {
          const body = JSON.stringify(input)
          const response = await fetchWithoutRedirects(url, {
            method: 'POST',
            headers: statuspage_headers(token, true),
            body,
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: statuspage_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Statuspage request failed' }
        }
      },
    },
  },

  // Reuses the module's own read-only `list_pages` call, so endpoint and auth stay in one place.
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    try {
      const result = await statuspageConnector.operations.list_pages.execute(ctx, {})
      if (result.error) { recordProbeFailure('statuspage', result.error); return false }
      return true
    } catch (probeError) { recordProbeFailure('statuspage', probeError); return false }
  },
}

export default statuspageConnector
