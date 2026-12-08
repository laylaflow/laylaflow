import { fetchToPublicHost } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { recordProbeFailure } from './probe-diagnostics'

import { readBoundedJson } from '@/services/http-utils'

/**
 * NocoDB open-source Airtable alternative. Uses an API token. Base URL is the user NocoDB instance.
 */
const BASE = '' // User-provided base URL

function nocodb_token(ctx: ConnectorContext): string {
  return String(ctx.auth.accessToken || ctx.auth.apiKey || '')
}

function nocodb_headers(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  // NocoDB API tokens are sent in the xc-token header (xc-auth is for a signed-in session token).
  if (token) headers['xc-token'] = token
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function nocodb_error(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  return `NocoDB API error ${status}`
}

const nocodbConnector: ConnectorDefinition = {
  key: 'nocodb',
  name: 'NocoDB',
  operations: {
    list_tables: {
      name: 'List Tables',
      description: 'List tables in a project',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = nocodb_token(ctx)
        if (!token) return { data: null, error: 'NocoDB API key is required' }
        const baseUrl = String((ctx.auth as Record<string, unknown>).baseUrl || input.baseUrl || '')
        if (!baseUrl) return { data: null, error: 'NocoDB base URL is required' }
        const url = `${baseUrl}/api/v1/db/meta/projects/${String(input.project_id)}/tables`
        try {
          const response = await fetchToPublicHost(url, {
            method: 'GET',
            headers: nocodb_headers(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: nocodb_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'NocoDB request failed' }
        }
      },
    },
    list_records: {
      name: 'List Records',
      description: 'List records in a table',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = nocodb_token(ctx)
        if (!token) return { data: null, error: 'NocoDB API key is required' }
        const baseUrl = String((ctx.auth as Record<string, unknown>).baseUrl || input.baseUrl || '')
        if (!baseUrl) return { data: null, error: 'NocoDB base URL is required' }
        const url = `${baseUrl}/api/v1/db/data/${String(input.project_id)}/${String(input.table_name)}`
        try {
          const response = await fetchToPublicHost(url, {
            method: 'GET',
            headers: nocodb_headers(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: nocodb_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'NocoDB request failed' }
        }
      },
    },
    create_record: {
      name: 'Create Record',
      description: 'Create a record. Writes data.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = nocodb_token(ctx)
        if (!token) return { data: null, error: 'NocoDB API key is required' }
        const baseUrl = String((ctx.auth as Record<string, unknown>).baseUrl || input.baseUrl || '')
        if (!baseUrl) return { data: null, error: 'NocoDB base URL is required' }
        const url = `${baseUrl}/api/v1/db/data/${String(input.project_id)}/${String(input.table_name)}`
        try {
          const body = JSON.stringify(input)
          const response = await fetchToPublicHost(url, {
            method: 'POST',
            headers: nocodb_headers(token, true),
            body,
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: nocodb_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'NocoDB request failed' }
        }
      },
    },
  },

  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const token = nocodb_token(ctx)
    const baseUrl = String((ctx.auth as Record<string, unknown>).baseUrl || '')
    if (!token || !baseUrl) { recordProbeFailure('nocodb', 'NocoDB API token and base URL are required'); return false }
    try {
      const response = await fetchToPublicHost(`${baseUrl}/api/v1/db/meta/projects/`, {
        method: 'GET',
        headers: nocodb_headers(token),
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      if (!response.ok) { recordProbeFailure('nocodb', `NocoDB rejected the API token (HTTP ${response.status})`); return false }
      return true
    } catch (probeError) { recordProbeFailure('nocodb', probeError); return false }
  },
}

export default nocodbConnector
