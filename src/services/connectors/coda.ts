import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * Coda connector — uses a Bearer API token.
 * API: https://coda.io/developers
 */
const CODA_BASE = 'https://coda.io/apis/v1'

function codaToken(ctx: ConnectorContext): string {
  return String(ctx.auth.apiKey || ctx.auth.accessToken || '')
}

function codaHeaders(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Authorization: `Bearer ${token}`, Accept: 'application/json' }
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function codaError(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.errorMessage && typeof obj.errorMessage === 'string') return obj.errorMessage
  return `Coda API error ${status}`
}

const codaConnector: ConnectorDefinition = {
  key: 'coda',
  name: 'Coda',
  operations: {
    list_docs: {
      name: 'List Docs',
      description: 'List Coda docs accessible to the API token',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = codaToken(ctx)
        if (!token) return { data: null, error: 'Coda API token is required' }
        const limit = clampPageSize(Number(input.limit || 25), { fallback: 25, max: 100 })
        const params = new URLSearchParams({ limit: String(limit) })
        if (input.page_token) params.set('pageToken', String(input.page_token))
        try {
          const response = await fetchWithoutRedirects(`${CODA_BASE}/docs?${params.toString()}`, {
            method: 'GET',
            headers: codaHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: codaError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { docs: (data as Record<string, unknown>).items || [], next_page_token: (data as Record<string, unknown>).nextPageToken } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Coda request failed' } }
      },
    },
    get_doc: {
      name: 'Get Doc',
      description: 'Get a Coda doc by ID',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = codaToken(ctx)
        if (!token) return { data: null, error: 'Coda API token is required' }
        const docId = String(input.doc_id || '')
        if (!docId) return { data: null, error: 'doc_id is required' }
        try {
          const response = await fetchWithoutRedirects(`${CODA_BASE}/docs/${encodeURIComponent(docId)}`, {
            method: 'GET',
            headers: codaHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: codaError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { doc: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Coda request failed' } }
      },
    },
    list_tables: {
      name: 'List Tables',
      description: 'List tables in a Coda doc',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = codaToken(ctx)
        if (!token) return { data: null, error: 'Coda API token is required' }
        const docId = String(input.doc_id || '')
        if (!docId) return { data: null, error: 'doc_id is required' }
        const limit = clampPageSize(Number(input.limit || 25), { fallback: 25, max: 100 })
        const params = new URLSearchParams({ limit: String(limit) })
        if (input.page_token) params.set('pageToken', String(input.page_token))
        try {
          const response = await fetchWithoutRedirects(`${CODA_BASE}/docs/${encodeURIComponent(docId)}/tables?${params.toString()}`, {
            method: 'GET',
            headers: codaHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: codaError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { tables: (data as Record<string, unknown>).items || [], next_page_token: (data as Record<string, unknown>).nextPageToken } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Coda request failed' } }
      },
    },
    list_rows: {
      name: 'List Rows',
      description: 'List rows in a Coda table',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = codaToken(ctx)
        if (!token) return { data: null, error: 'Coda API token is required' }
        const docId = String(input.doc_id || '')
        if (!docId) return { data: null, error: 'doc_id is required' }
        const tableId = String(input.table_id || '')
        if (!tableId) return { data: null, error: 'table_id is required' }
        const limit = clampPageSize(Number(input.limit || 25), { fallback: 25, max: 100 })
        const params = new URLSearchParams({ limit: String(limit) })
        if (input.page_token) params.set('pageToken', String(input.page_token))
        if (input.use_column_names === true) params.set('useColumnNames', 'true')
        if (input.query) params.set('query', String(input.query))
        try {
          const response = await fetchWithoutRedirects(`${CODA_BASE}/docs/${encodeURIComponent(docId)}/tables/${encodeURIComponent(tableId)}/rows?${params.toString()}`, {
            method: 'GET',
            headers: codaHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: codaError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { rows: (data as Record<string, unknown>).items || [], next_page_token: (data as Record<string, unknown>).nextPageToken } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Coda request failed' } }
      },
    },
    insert_row: {
      name: 'Insert Row',
      description: 'Insert one or more rows into a Coda table. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = codaToken(ctx)
        if (!token) return { data: null, error: 'Coda API token is required' }
        const docId = String(input.doc_id || '')
        if (!docId) return { data: null, error: 'doc_id is required' }
        const tableId = String(input.table_id || '')
        if (!tableId) return { data: null, error: 'table_id is required' }
        const rows = input.rows
        if (!Array.isArray(rows) || rows.length === 0) return { data: null, error: 'rows (array of {cells: [{column, value}]}) is required' }
        const body: Record<string, unknown> = { rows }
        if (input.key_columns && Array.isArray(input.key_columns)) body.keyColumns = input.key_columns
        try {
          const response = await fetchWithoutRedirects(`${CODA_BASE}/docs/${encodeURIComponent(docId)}/tables/${encodeURIComponent(tableId)}/rows`, {
            method: 'POST',
            headers: codaHeaders(token, true),
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: codaError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { result: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Coda request failed' } }
      },
    },
    update_row: {
      name: 'Update Row',
      description: 'Update a row in a Coda table by row ID. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = codaToken(ctx)
        if (!token) return { data: null, error: 'Coda API token is required' }
        const docId = String(input.doc_id || '')
        if (!docId) return { data: null, error: 'doc_id is required' }
        const tableId = String(input.table_id || '')
        if (!tableId) return { data: null, error: 'table_id is required' }
        const rowId = String(input.row_id || '')
        if (!rowId) return { data: null, error: 'row_id is required' }
        const row = input.row
        if (!row || typeof row !== 'object') return { data: null, error: 'row (object with cells array) is required' }
        const body: Record<string, unknown> = { row }
        try {
          const response = await fetchWithoutRedirects(`${CODA_BASE}/docs/${encodeURIComponent(docId)}/tables/${encodeURIComponent(tableId)}/rows/${encodeURIComponent(rowId)}`, {
            method: 'PUT',
            headers: codaHeaders(token, true),
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: codaError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { result: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Coda request failed' } }
      },
    },
    delete_row: {
      name: 'Delete Row',
      description: 'Delete a row from a Coda table by row ID. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = codaToken(ctx)
        if (!token) return { data: null, error: 'Coda API token is required' }
        const docId = String(input.doc_id || '')
        if (!docId) return { data: null, error: 'doc_id is required' }
        const tableId = String(input.table_id || '')
        if (!tableId) return { data: null, error: 'table_id is required' }
        const rowId = String(input.row_id || '')
        if (!rowId) return { data: null, error: 'row_id is required' }
        try {
          const response = await fetchWithoutRedirects(`${CODA_BASE}/docs/${encodeURIComponent(docId)}/tables/${encodeURIComponent(tableId)}/rows/${encodeURIComponent(rowId)}`, {
            method: 'DELETE',
            headers: codaHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: codaError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { deleted: true, row_id: rowId } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Coda request failed' } }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const token = codaToken(ctx)
    if (!token) return false
    try {
      const response = await fetchWithoutRedirects(`${CODA_BASE}/docs?limit=1`, {
        headers: codaHeaders(token),
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) { recordProbeFailure('coda', probeError); return false }
  },
}

export default codaConnector
