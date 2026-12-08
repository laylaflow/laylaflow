import { fetchWithoutRedirects } from './http-client'
import { recordProbeFailure } from './probe-diagnostics'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'

/**
 * PagerDuty incident management connector. Uses a REST API token. API: https://developer.pagerduty.com/
 */
const BASE = 'https://api.pagerduty.com'

function pagerduty_token(ctx: ConnectorContext): string {
  return String(ctx.auth.apiKey || '')
}

function pagerduty_headers(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (token) headers['X-API-Key'] = token
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function pagerduty_error(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  return `PagerDuty API error ${status}`
}

const pagerdutyConnector: ConnectorDefinition = {
  key: 'pagerduty',
  name: 'PagerDuty',
  operations: {
    list_incidents: {
      name: 'List Incidents',
      description: 'List incidents in PagerDuty',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = pagerduty_token(ctx)
        if (!token) return { data: null, error: 'PagerDuty API key is required' }
        const url = `${BASE}/incidents`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: pagerduty_headers(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: pagerduty_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'PagerDuty request failed' }
        }
      },
    },
    get_incident: {
      name: 'Get Incident',
      description: 'Get an incident by id',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = pagerduty_token(ctx)
        if (!token) return { data: null, error: 'PagerDuty API key is required' }
        const url = `${BASE}/incidents/${String(input.incident_id)}`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: pagerduty_headers(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: pagerduty_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'PagerDuty request failed' }
        }
      },
    },
    list_services: {
      name: 'List Services',
      description: 'List services in PagerDuty',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = pagerduty_token(ctx)
        if (!token) return { data: null, error: 'PagerDuty API key is required' }
        const url = `${BASE}/services`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: pagerduty_headers(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: pagerduty_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'PagerDuty request failed' }
        }
      },
    },
    create_incident: {
      name: 'Create Incident',
      description: 'Create a new incident. Writes data.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = pagerduty_token(ctx)
        if (!token) return { data: null, error: 'PagerDuty API key is required' }
        const url = `${BASE}/incidents`
        try {
          const body = JSON.stringify(input)
          const response = await fetchWithoutRedirects(url, {
            method: 'POST',
            headers: pagerduty_headers(token, true),
            body,
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: pagerduty_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'PagerDuty request failed' }
        }
      },
    },
  },

  // Reuses the module's own read-only `list_services` call, so endpoint and auth stay in one place.
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    try {
      const result = await pagerdutyConnector.operations.list_services.execute(ctx, {})
      if (result.error) { recordProbeFailure('pagerduty', result.error); return false }
      return true
    } catch (probeError) { recordProbeFailure('pagerduty', probeError); return false }
  },
}

export default pagerdutyConnector
