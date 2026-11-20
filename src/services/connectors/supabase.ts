import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * Supabase connector — uses the project URL from the credential's `site`
 * field and the service_role (or anon) API key in the `apikey` header and
 * `Authorization: Bearer`. The PostgREST surface (`/rest/v1/...`) is what
 * list/insert/update/delete/rpc operations target.
 * API: https://supabase.com/docs/reference/javascript
 *
 * PostgREST conventions:
 *   - GET    /rest/v1/{table}?select=col1,col2       → list rows
 *   - POST   /rest/v1/{table}                       → insert row (Prefer: return=representation)
 *   - PATCH  /rest/v1/{table}?id=eq.{id}            → update row (Prefer: return=representation)
 *   - DELETE /rest/v1/{table}?id=eq.{id}            → delete row (Prefer: return=representation)
 *   - GET    /rest/v1/                              → schema introspection (OpenAPI)
 *   - POST   /rest/v1/rpc/{function_name}           → invoke a database function
 *
 * All write operations must include `Prefer: return=representation` so
 * the caller can verify what changed.
 */
function supabaseConfig(ctx: ConnectorContext): { baseUrl: string; apiKey: string } {
  const rawSite = String((ctx.auth as Record<string, unknown>).site || (ctx.auth as Record<string, unknown>).url || '')
  const baseUrl = rawSite.replace(/\/$/, '').trim()
  const apiKey = String(ctx.auth.apiKey || ctx.auth.accessToken || '')
  return { baseUrl, apiKey }
}

function supabaseHeaders(apiKey: string, json = false, prefer?: string): Record<string, string> {
  const headers: Record<string, string> = { apikey: apiKey, Authorization: `Bearer ${apiKey}`, Accept: 'application/json' }
  if (json) headers['Content-Type'] = 'application/json'
  if (prefer) headers['Prefer'] = prefer
  return headers
}

/** Validate the table name so we cannot be tricked into building an arbitrary path. */
function validateTable(table: unknown): string {
  const t = String(table || '')
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(t)) throw new Error('invalid_table_name')
  return t
}

/** Validate the function name for rpc calls. */
function validateFunctionName(name: unknown): string {
  const n = String(name || '')
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(n)) throw new Error('invalid_function_name')
  return n
}

/** Build the query-string filter for a row selector (e.g. id=eq.123). */
function buildRowFilter(input: Record<string, unknown>): string {
  const column = String(input.column || 'id')
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(column)) throw new Error('invalid_column_name')
  const value = input.value
  if (value === undefined || value === null || value === '') throw new Error('value is required (the row identifier)')
  const op = String(input.op || 'eq')
  if (!/^[a-z]+$/.test(op)) throw new Error('invalid_operator')
  const encoded = typeof value === 'number' ? String(value) : encodeURIComponent(String(value))
  return `${column}=${op}.${encoded}`
}

const supabaseConnector: ConnectorDefinition = {
  key: 'supabase',
  name: 'Supabase',
  operations: {
    list_rows: {
      name: 'List Rows',
      description: 'List rows from a Supabase/PostgREST table',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const { baseUrl, apiKey } = supabaseConfig(ctx)
        if (!baseUrl) return { data: null, error: 'Supabase project URL is required (set as "site" field, e.g. https://xyz.supabase.co)' }
        if (!apiKey) return { data: null, error: 'Supabase API key is required' }
        let table: string
        try { table = validateTable(input.table) } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'invalid table' } }
        const limit = clampPageSize(Number(input.limit || 100), { fallback: 100, max: 1000 })
        const select = String(input.select || '*')
        const params = new URLSearchParams({ select })
        // PostgREST reads the limit from a `limit` query parameter.
        params.set('limit', String(limit))
        if (input.offset) params.set('offset', String(input.offset))
        if (input.order) {
          const order = String(input.order)
          if (/^[A-Za-z_][A-Za-z0-9_]*\.(asc|desc|asc_nulls_first|asc_nulls_last|desc_nulls_first|desc_nulls_last)$/.test(order)) {
            params.set('order', order)
          }
        }
        if (input.filter && typeof input.filter === 'object') {
          for (const [k, v] of Object.entries(input.filter as Record<string, unknown>)) {
            if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) continue
            if (v === undefined || v === null) continue
            params.set(k, typeof v === 'number' ? `eq.${v}` : `eq.${encodeURIComponent(String(v))}`)
          }
        }
        try {
          const response = await fetchWithoutRedirects(`${baseUrl}/rest/v1/${table}?${params.toString()}`, {
            method: 'GET',
            headers: supabaseHeaders(apiKey),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = typeof (data as Record<string, unknown>)?.message === 'string' ? String((data as Record<string, unknown>).message) : `Supabase API error ${response.status}`
            return { data, error: msg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { rows: Array.isArray(data) ? data : [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Supabase request failed' } }
      },
    },
    insert_row: {
      name: 'Insert Row',
      description: 'Insert a row into a Supabase/PostgREST table. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const { baseUrl, apiKey } = supabaseConfig(ctx)
        if (!baseUrl) return { data: null, error: 'Supabase project URL is required' }
        if (!apiKey) return { data: null, error: 'Supabase API key is required' }
        let table: string
        try { table = validateTable(input.table) } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'invalid table' } }
        const row = input.row
        if (!row || typeof row !== 'object') return { data: null, error: 'row (object) is required' }
        try {
          const response = await fetchWithoutRedirects(`${baseUrl}/rest/v1/${table}`, {
            method: 'POST',
            headers: supabaseHeaders(apiKey, true, 'return=representation'),
            body: JSON.stringify(row),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = typeof (data as Record<string, unknown>)?.message === 'string' ? String((data as Record<string, unknown>).message) : `Supabase API error ${response.status}`
            return { data, error: msg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { inserted: Array.isArray(data) ? data : [data] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Supabase request failed' } }
      },
    },
    update_row: {
      name: 'Update Row',
      description: 'Update rows in a Supabase/PostgREST table by filter. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const { baseUrl, apiKey } = supabaseConfig(ctx)
        if (!baseUrl) return { data: null, error: 'Supabase project URL is required' }
        if (!apiKey) return { data: null, error: 'Supabase API key is required' }
        let table: string
        try { table = validateTable(input.table) } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'invalid table' } }
        const values = input.values
        if (!values || typeof values !== 'object') return { data: null, error: 'values (object) is required — the columns to set' }
        let filter: string
        try { filter = buildRowFilter(input) } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'invalid filter' } }
        try {
          const response = await fetchWithoutRedirects(`${baseUrl}/rest/v1/${table}?${filter}`, {
            method: 'PATCH',
            headers: supabaseHeaders(apiKey, true, 'return=representation'),
            body: JSON.stringify(values),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = typeof (data as Record<string, unknown>)?.message === 'string' ? String((data as Record<string, unknown>).message) : `Supabase API error ${response.status}`
            return { data, error: msg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { updated: Array.isArray(data) ? data : [data] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Supabase request failed' } }
      },
    },
    delete_row: {
      name: 'Delete Row',
      description: 'Delete rows in a Supabase/PostgREST table by filter. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const { baseUrl, apiKey } = supabaseConfig(ctx)
        if (!baseUrl) return { data: null, error: 'Supabase project URL is required' }
        if (!apiKey) return { data: null, error: 'Supabase API key is required' }
        let table: string
        try { table = validateTable(input.table) } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'invalid table' } }
        let filter: string
        try { filter = buildRowFilter(input) } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'invalid filter' } }
        try {
          const response = await fetchWithoutRedirects(`${baseUrl}/rest/v1/${table}?${filter}`, {
            method: 'DELETE',
            headers: supabaseHeaders(apiKey, false, 'return=representation'),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = typeof (data as Record<string, unknown>)?.message === 'string' ? String((data as Record<string, unknown>).message) : `Supabase API error ${response.status}`
            return { data, error: msg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { deleted: Array.isArray(data) ? data : [data] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Supabase request failed' } }
      },
    },
    list_tables: {
      name: 'List Tables',
      description: 'Get the PostgREST OpenAPI schema (the available tables/RPC functions)',
      async execute(ctx: ConnectorContext): Promise<ConnectorResponse> {
        const { baseUrl, apiKey } = supabaseConfig(ctx)
        if (!baseUrl) return { data: null, error: 'Supabase project URL is required' }
        if (!apiKey) return { data: null, error: 'Supabase API key is required' }
        try {
          const response = await fetchWithoutRedirects(`${baseUrl}/rest/v1/`, {
            method: 'GET',
            headers: { ...supabaseHeaders(apiKey), Accept: 'application/openapi+json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = typeof (data as Record<string, unknown>)?.message === 'string' ? String((data as Record<string, unknown>).message) : `Supabase API error ${response.status}`
            return { data, error: msg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          // The PostgREST root returns an OpenAPI swagger document; surface
          // the paths as the table/function listing.
          const paths = (data as Record<string, unknown>).paths || {}
          return { data: { definitions: (data as Record<string, unknown>).definitions || {}, paths } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Supabase request failed' } }
      },
    },
    rpc_call: {
      name: 'RPC Call',
      description: 'Invoke a PostgREST RPC function by name. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const { baseUrl, apiKey } = supabaseConfig(ctx)
        if (!baseUrl) return { data: null, error: 'Supabase project URL is required' }
        if (!apiKey) return { data: null, error: 'Supabase API key is required' }
        let fnName: string
        try { fnName = validateFunctionName(input.function_name) } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'invalid function name' } }
        const params = input.params && typeof input.params === 'object' ? input.params : {}
        try {
          const response = await fetchWithoutRedirects(`${baseUrl}/rest/v1/rpc/${fnName}`, {
            method: 'POST',
            headers: supabaseHeaders(apiKey, true),
            body: JSON.stringify(params),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = typeof (data as Record<string, unknown>)?.message === 'string' ? String((data as Record<string, unknown>).message) : `Supabase API error ${response.status}`
            return { data, error: msg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { result: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Supabase request failed' } }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const { baseUrl, apiKey } = supabaseConfig(ctx)
    if (!baseUrl || !apiKey) return false
    try {
      // A HEAD against the PostgREST root confirms both the URL and the key
      // without pulling the full OpenAPI document.
      const response = await fetchWithoutRedirects(`${baseUrl}/rest/v1/`, {
        method: 'GET',
        headers: { apikey: apiKey, Authorization: `Bearer ${apiKey}`, Accept: 'application/openapi+json' },
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) { recordProbeFailure('supabase', probeError); return false }
  },
}

export default supabaseConnector
