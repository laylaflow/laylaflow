import { fetchWithoutRedirects } from './http-client'
import { recordProbeFailure } from './probe-diagnostics'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'

/**
 * Wufoo forms connector. Uses an API key. API: https://wufoo.com/docs/api/
 */
const BASE = 'https://{subdomain}.wufoo.com/api/v3'

function wufoo_token(ctx: ConnectorContext): string {
  return String(ctx.auth.apiKey || '')
}

function wufoo_headers(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (token) headers['X-API-Key'] = token
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function wufoo_error(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  return `Wufoo API error ${status}`
}

const wufooConnector: ConnectorDefinition = {
  key: 'wufoo',
  name: 'Wufoo',
  operations: {
    list_forms: {
      name: 'List Forms',
      description: 'List forms in Wufoo',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = `${BASE}/forms.json`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: wufoo_headers(wufoo_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: wufoo_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Wufoo request failed' }
        }
      },
    },
    get_form: {
      name: 'Get Form',
      description: 'Get a form by id',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = `${BASE}/forms/${String(input.form_id)}.json`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: wufoo_headers(wufoo_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: wufoo_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Wufoo request failed' }
        }
      },
    },
    list_entries: {
      name: 'List Entries',
      description: 'List entries for a form',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = `${BASE}/forms/${String(input.form_id)}/entries.json`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: wufoo_headers(wufoo_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: wufoo_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Wufoo request failed' }
        }
      },
    },
  },

  // Reuses the module's own read-only `list_forms` call, so endpoint and auth stay in one place.
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    try {
      const result = await wufooConnector.operations.list_forms.execute(ctx, {})
      if (result.error) { recordProbeFailure('wufoo', result.error); return false }
      return true
    } catch (probeError) { recordProbeFailure('wufoo', probeError); return false }
  },
}

export default wufooConnector
