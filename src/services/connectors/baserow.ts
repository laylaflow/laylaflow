import { fetchToPublicHost } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { recordProbeFailure } from './probe-diagnostics'

import { readBoundedJson } from '@/services/http-utils'

/**
 * Baserow open-source no-code database. Uses a JWT or token. Base URL is the user Baserow instance.
 */
const BASE = '' // User-provided base URL

function baserow_token(ctx: ConnectorContext): string {
  return String(ctx.auth.accessToken || ctx.auth.apiKey || '')
}

function baserow_headers(token: string, json = false, scheme: 'Token' | 'JWT' = 'Token'): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  // Baserow database tokens use "Token <key>" and session JWTs use "JWT <token>"; it does not accept Bearer.
  if (token) headers.Authorization = `${scheme} ${token}`
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

/** A signed-in session token is a JWT; a pasted API key is a database token. */
function baserow_scheme(ctx: ConnectorContext): 'Token' | 'JWT' {
  return ctx.auth.accessToken ? 'JWT' : 'Token'
}

function baserow_error(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  return `Baserow API error ${status}`
}

const baserowConnector: ConnectorDefinition = {
  key: 'baserow',
  name: 'Baserow',
  operations: {
    list_tables: {
      name: 'List Tables',
      description: 'List tables in a database',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = baserow_token(ctx)
        if (!token) return { data: null, error: 'Baserow API key is required' }
        const baseUrl = String((ctx.auth as Record<string, unknown>).baseUrl || input.baseUrl || '')
        if (!baseUrl) return { data: null, error: 'Baserow base URL is required' }
        const url = `${baseUrl}/api/database/tables/database/${String(input.database_id)}/`
        try {
          const response = await fetchToPublicHost(url, {
            method: 'GET',
            headers: baserow_headers(token, false, baserow_scheme(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: baserow_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Baserow request failed' }
        }
      },
    },
    list_rows: {
      name: 'List Rows',
      description: 'List rows in a table',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = baserow_token(ctx)
        if (!token) return { data: null, error: 'Baserow API key is required' }
        const baseUrl = String((ctx.auth as Record<string, unknown>).baseUrl || input.baseUrl || '')
        if (!baseUrl) return { data: null, error: 'Baserow base URL is required' }
        const url = `${baseUrl}/api/database/rows/table/${String(input.table_id)}/`
        try {
          const response = await fetchToPublicHost(url, {
            method: 'GET',
            headers: baserow_headers(token, false, baserow_scheme(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: baserow_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Baserow request failed' }
        }
      },
    },
    create_row: {
      name: 'Create Row',
      description: 'Create a row. Writes data.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = baserow_token(ctx)
        if (!token) return { data: null, error: 'Baserow API key is required' }
        const baseUrl = String((ctx.auth as Record<string, unknown>).baseUrl || input.baseUrl || '')
        if (!baseUrl) return { data: null, error: 'Baserow base URL is required' }
        const url = `${baseUrl}/api/database/rows/table/${String(input.table_id)}/`
        try {
          const body = JSON.stringify(input)
          const response = await fetchToPublicHost(url, {
            method: 'POST',
            headers: baserow_headers(token, true, baserow_scheme(ctx)),
            body,
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: baserow_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Baserow request failed' }
        }
      },
    },
  },

  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const token = baserow_token(ctx)
    const baseUrl = String((ctx.auth as Record<string, unknown>).baseUrl || '').replace(/\/+$/, '')
    if (!token || !baseUrl) { recordProbeFailure('baserow', 'Baserow token and base URL are required'); return false }
    const scheme = baserow_scheme(ctx)
    // A database token has a documented check route (200 valid, 403 not); a JWT is checked by listing workspaces.
    const path = scheme === 'Token' ? '/api/database/tokens/check/' : '/api/workspaces/'
    try {
      const response = await fetchToPublicHost(`${baseUrl}${path}`, { method: 'GET', headers: baserow_headers(token, false, scheme), signal: ctx.signal ?? AbortSignal.timeout(10000) })
      if (!response.ok) { recordProbeFailure('baserow', `Baserow rejected the ${scheme === 'Token' ? 'database token' : 'JWT'} (HTTP ${response.status})`); return false }
      return true
    } catch (probeError) { recordProbeFailure('baserow', probeError); return false }
  },
}

export default baserowConnector
