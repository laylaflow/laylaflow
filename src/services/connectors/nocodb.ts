import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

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
  if (token) headers.Authorization = `Bearer ${token}`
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
          const response = await fetchWithoutRedirects(url, {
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
          const response = await fetchWithoutRedirects(url, {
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
          const response = await fetchWithoutRedirects(url, {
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
}

export default nocodbConnector
