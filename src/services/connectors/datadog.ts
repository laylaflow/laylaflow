import { fetchWithoutRedirects } from './http-client'
import { recordProbeFailure } from './probe-diagnostics'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'

/**
 * Datadog monitoring connector. Uses an API key + app key. API: https://docs.datadoghq.com/api/
 */
const BASE = 'https://api.datadoghq.com/api/v1'

function datadog_headers(ctx: ConnectorContext): Record<string, string> | null {
  const apiKey = String(ctx.auth.apiKey || '')
  const appKey = String(ctx.auth.appKey || ctx.auth.app_key || ctx.auth.password || '')
  if (!apiKey || !appKey) return null
  return {
    Accept: 'application/json',
    'DD-API-KEY': apiKey,
    'DD-APPLICATION-KEY': appKey,
  }
}

function datadog_error(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  return `Datadog API error ${status}`
}

const datadogConnector: ConnectorDefinition = {
  key: 'datadog',
  name: 'Datadog',
  operations: {
    list_monitors: {
      name: 'List Monitors',
      description: 'List monitors in Datadog',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const headers = datadog_headers(ctx)
        if (!headers) return { data: null, error: 'Datadog API key and application key are required' }
        const url = `${BASE}/monitor`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers,
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: datadog_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Datadog request failed' }
        }
      },
    },
    get_monitor: {
      name: 'Get Monitor',
      description: 'Get a monitor by id',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const headers = datadog_headers(ctx)
        if (!headers) return { data: null, error: 'Datadog API key and application key are required' }
        const url = `${BASE}/monitor/${String(input.monitor_id)}`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers,
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: datadog_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Datadog request failed' }
        }
      },
    },
    list_downtimes: {
      name: 'List Downtimes',
      description: 'List scheduled downtimes',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const headers = datadog_headers(ctx)
        if (!headers) return { data: null, error: 'Datadog API key and application key are required' }
        const url = `${BASE}/downtime`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers,
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: datadog_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Datadog request failed' }
        }
      },
    },
  },

  // Reuses the module's own read-only `list_monitors` call, so endpoint and auth stay in one place.
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    try {
      const result = await datadogConnector.operations.list_monitors.execute(ctx, {})
      if (result.error) { recordProbeFailure('datadog', result.error); return false }
      return true
    } catch (probeError) { recordProbeFailure('datadog', probeError); return false }
  },
}

export default datadogConnector
