import { fetchWithoutRedirects } from './http-client'
import { recordProbeFailure } from './probe-diagnostics'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'

/**
 * New Relic monitoring connector. Uses a REST API key. API: https://docs.newrelic.com/
 */
const BASE = 'https://api.newrelic.com/v2'

function new_relic_token(ctx: ConnectorContext): string {
  return String(ctx.auth.apiKey || '')
}

function new_relic_headers(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (token) headers['X-API-Key'] = token
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function new_relic_error(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  return `New Relic API error ${status}`
}

const new_relicConnector: ConnectorDefinition = {
  key: 'new_relic',
  name: 'New Relic',
  operations: {
    list_applications: {
      name: 'List Applications',
      description: 'List applications in New Relic',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = new_relic_token(ctx)
        if (!token) return { data: null, error: 'New Relic API key is required' }
        const url = `${BASE}/applications.json`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: new_relic_headers(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: new_relic_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'New Relic request failed' }
        }
      },
    },
    get_application: {
      name: 'Get Application',
      description: 'Get an application by id',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = new_relic_token(ctx)
        if (!token) return { data: null, error: 'New Relic API key is required' }
        const url = `${BASE}/applications/${String(input.application_id)}.json`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: new_relic_headers(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: new_relic_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'New Relic request failed' }
        }
      },
    },
    list_alerts: {
      name: 'List Alerts',
      description: 'List alert violations',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = new_relic_token(ctx)
        if (!token) return { data: null, error: 'New Relic API key is required' }
        const url = `${BASE}/alerts_violations.json`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: new_relic_headers(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: new_relic_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'New Relic request failed' }
        }
      },
    },
  },

  // Reuses the module's own read-only `list_applications` call, so endpoint and auth stay in one place.
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    try {
      const result = await new_relicConnector.operations.list_applications.execute(ctx, {})
      if (result.error) { recordProbeFailure('new_relic', result.error); return false }
      return true
    } catch (probeError) { recordProbeFailure('new_relic', probeError); return false }
  },
}

export default new_relicConnector
