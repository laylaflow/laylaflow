import { fetchWithoutRedirects } from './http-client'
import { recordProbeFailure } from './probe-diagnostics'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'

/**
 * Harvest time tracking connector. Uses an OAuth access token. API: https://help.getharvest.com/api-v2/
 */
const BASE = 'https://api.harvestapp.com/v2'

function harvest_token(ctx: ConnectorContext): string {
  return String(ctx.auth.accessToken || ctx.auth.apiKey || '')
}

function harvest_headers(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (token) headers.Authorization = `Bearer ${token}`
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function harvest_error(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  return `Harvest API error ${status}`
}

const harvestConnector: ConnectorDefinition = {
  key: 'harvest',
  name: 'Harvest',
  operations: {
    list_time_entries: {
      name: 'List Time Entries',
      description: 'List time entries in Harvest',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = `${BASE}/time_entries`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: harvest_headers(harvest_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: harvest_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Harvest request failed' }
        }
      },
    },
    get_time_entry: {
      name: 'Get Time Entry',
      description: 'Get a time entry by id',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = `${BASE}/time_entries/${String(input.time_entry_id)}`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: harvest_headers(harvest_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: harvest_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Harvest request failed' }
        }
      },
    },
    list_projects: {
      name: 'List Projects',
      description: 'List projects in Harvest',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = `${BASE}/projects`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: harvest_headers(harvest_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: harvest_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Harvest request failed' }
        }
      },
    },
  },

  // Reuses the module's own read-only `list_projects` call, so endpoint and auth stay in one place.
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    try {
      const result = await harvestConnector.operations.list_projects.execute(ctx, {})
      if (result.error) { recordProbeFailure('harvest', result.error); return false }
      return true
    } catch (probeError) { recordProbeFailure('harvest', probeError); return false }
  },
}

export default harvestConnector
