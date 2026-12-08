import { fetchWithoutRedirects } from './http-client'
import { recordProbeFailure } from './probe-diagnostics'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'

/**
 * Pardot connector — uses an API key. API: https://developer.salesforce.com/docs/marketing/pardot/
 */
const BASE = 'https://pi.pardot.com'

function pardot_token(ctx: ConnectorContext): string {
  return String(ctx.auth.accessToken || ctx.auth.apiKey || '')
}

function pardot_headers(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (token) headers.Authorization = `Bearer ${token}`
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function pardot_error(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  return `Pardot API error ${status}`
}

const pardotConnector: ConnectorDefinition = {
  key: 'pardot',
  name: 'Pardot',
  operations: {
    list_prospects: {
      name: 'List Prospects',
      description: 'List prospects in Pardot',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = pardot_token(ctx)
        if (!token) return { data: null, error: 'Pardot API key is required' }
        const url = `${BASE}/api/v5/objects/prospects`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: pardot_headers(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: pardot_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Pardot request failed' }
        }
      },
    },
    create_prospect: {
      name: 'Create Prospect',
      description: 'Create a new prospect. Writes data.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = pardot_token(ctx)
        if (!token) return { data: null, error: 'Pardot API key is required' }
        const url = `${BASE}/api/v5/objects/prospects`
        try {
          const body = JSON.stringify(input)
          const response = await fetchWithoutRedirects(url, {
            method: 'POST',
            headers: pardot_headers(token, true),
            body,
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: pardot_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Pardot request failed' }
        }
      },
    },
  },

  // Reuses the module's own read-only `list_prospects` call, so endpoint and auth stay in one place.
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    try {
      const result = await pardotConnector.operations.list_prospects.execute(ctx, {})
      if (result.error) { recordProbeFailure('pardot', result.error); return false }
      return true
    } catch (probeError) { recordProbeFailure('pardot', probeError); return false }
  },
}

export default pardotConnector
