import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * Smartsheet connector — uses a Bearer access token.
 * API: https://smartsheet.redoc.ly/
 */
const SMARTSHEET_BASE = 'https://api.smartsheet.com/2.0'

function smartsheetToken(ctx: ConnectorContext): string {
  return String(ctx.auth.apiKey || ctx.auth.accessToken || '')
}

function smartsheetHeaders(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Authorization: `Bearer ${token}`, Accept: 'application/json' }
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function smartsheetError(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  const result = obj?.result
  if (result && typeof result === 'object') {
    const msg = (result as Record<string, unknown>).message
    if (typeof msg === 'string' && msg) return msg
  }
  if (obj?.message && typeof obj.message === 'string') return obj.message
  return `Smartsheet API error ${status}`
}

const smartsheetConnector: ConnectorDefinition = {
  key: 'smartsheet',
  name: 'Smartsheet',
  operations: {
    list_sheets: {
      name: 'List Sheets',
      description: 'List sheets in the Smartsheet account',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = smartsheetToken(ctx)
        if (!token) return { data: null, error: 'Smartsheet access token is required' }
        const pageSize = clampPageSize(Number(input.page_size || 100), { fallback: 100, max: 100 })
        const params = new URLSearchParams({ pageSize: String(pageSize) })
        if (input.page) params.set('page', String(input.page))
        try {
          const response = await fetchWithoutRedirects(`${SMARTSHEET_BASE}/sheets?${params.toString()}`, {
            method: 'GET',
            headers: smartsheetHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: smartsheetError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { sheets: (data as Record<string, unknown>).data || [], pageNumber: (data as Record<string, unknown>).pageNumber, totalPages: (data as Record<string, unknown>).totalPages } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Smartsheet request failed' } }
      },
    },
    get_sheet: {
      name: 'Get Sheet',
      description: 'Get a Smartsheet sheet by ID',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = smartsheetToken(ctx)
        if (!token) return { data: null, error: 'Smartsheet access token is required' }
        const sheetId = String(input.sheet_id || '')
        if (!sheetId) return { data: null, error: 'sheet_id is required' }
        try {
          const response = await fetchWithoutRedirects(`${SMARTSHEET_BASE}/sheets/${encodeURIComponent(sheetId)}`, {
            method: 'GET',
            headers: smartsheetHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: smartsheetError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { sheet: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Smartsheet request failed' } }
      },
    },
    add_row: {
      name: 'Add Row',
      description: 'Add one or more rows to a Smartsheet sheet. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = smartsheetToken(ctx)
        if (!token) return { data: null, error: 'Smartsheet access token is required' }
        const sheetId = String(input.sheet_id || '')
        if (!sheetId) return { data: null, error: 'sheet_id is required' }
        const cells = input.cells
        const rowsInput = input.rows
        let rows: unknown[]
        if (Array.isArray(rowsInput) && rowsInput.length > 0) {
          rows = rowsInput
        } else if (Array.isArray(cells) && cells.length > 0) {
          rows = [{ toTop: true, cells }]
        } else {
          return { data: null, error: 'either rows (array of row objects) or cells (array of cell objects) is required' }
        }
        const body: Record<string, unknown> = { toTop: true, rows }
        try {
          const response = await fetchWithoutRedirects(`${SMARTSHEET_BASE}/sheets/${encodeURIComponent(sheetId)}/rows`, {
            method: 'POST',
            headers: smartsheetHeaders(token, true),
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: smartsheetError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { result: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Smartsheet request failed' } }
      },
    },
    update_row: {
      name: 'Update Row',
      description: 'Update one or more rows in a Smartsheet sheet. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = smartsheetToken(ctx)
        if (!token) return { data: null, error: 'Smartsheet access token is required' }
        const sheetId = String(input.sheet_id || '')
        if (!sheetId) return { data: null, error: 'sheet_id is required' }
        const rows = input.rows
        if (!Array.isArray(rows) || rows.length === 0) return { data: null, error: 'rows (array of row update objects with id and cells) is required' }
        const body: Record<string, unknown> = { rows }
        try {
          const response = await fetchWithoutRedirects(`${SMARTSHEET_BASE}/sheets/${encodeURIComponent(sheetId)}/rows`, {
            method: 'PUT',
            headers: smartsheetHeaders(token, true),
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: smartsheetError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { result: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Smartsheet request failed' } }
      },
    },
    delete_row: {
      name: 'Delete Row',
      description: 'Delete one or more rows from a Smartsheet sheet. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = smartsheetToken(ctx)
        if (!token) return { data: null, error: 'Smartsheet access token is required' }
        const sheetId = String(input.sheet_id || '')
        if (!sheetId) return { data: null, error: 'sheet_id is required' }
        const rowIds = input.row_ids
        if (!Array.isArray(rowIds) || rowIds.length === 0) return { data: null, error: 'row_ids (array of row ids) is required' }
        const ids = rowIds.map(r => encodeURIComponent(String(r))).join(',')
        try {
          const response = await fetchWithoutRedirects(`${SMARTSHEET_BASE}/sheets/${encodeURIComponent(sheetId)}/rows?ids=${ids}`, {
            method: 'DELETE',
            headers: smartsheetHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: smartsheetError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { result: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Smartsheet request failed' } }
      },
    },
    list_workspaces: {
      name: 'List Workspaces',
      description: 'List workspaces in the Smartsheet account',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = smartsheetToken(ctx)
        if (!token) return { data: null, error: 'Smartsheet access token is required' }
        const pageSize = clampPageSize(Number(input.page_size || 100), { fallback: 100, max: 100 })
        const params = new URLSearchParams({ pageSize: String(pageSize) })
        if (input.page) params.set('page', String(input.page))
        try {
          const response = await fetchWithoutRedirects(`${SMARTSHEET_BASE}/workspaces?${params.toString()}`, {
            method: 'GET',
            headers: smartsheetHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: smartsheetError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { workspaces: (data as Record<string, unknown>).data || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Smartsheet request failed' } }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const token = smartsheetToken(ctx)
    if (!token) return false
    try {
      const response = await fetchWithoutRedirects(`${SMARTSHEET_BASE}/sheets?pageSize=1`, {
        headers: smartsheetHeaders(token),
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) { recordProbeFailure('smartsheet', probeError); return false }
  },
}

export default smartsheetConnector
