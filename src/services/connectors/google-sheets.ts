import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'
import { parseSpreadsheetId } from '@/lib/spreadsheet-id'
import { recordProbeFailure } from './probe-diagnostics'
/**
 * Google Sheets connector — OAuth2 required.
 * Sheets API v4: https://developers.google.com/sheets/api/reference/rest
 */

/**
 * AUDIT fix (L-4): the spreadsheet id is interpolated into the API path, so
 * it must be the plain id (or a docs.google.com link containing one) —
 * `parseSpreadsheetId` enforces the same grammar the Spreadsheet step uses
 * and prevents `?`/`/` from injecting path or query segments into the
 * request URL that carries the user's bearer token.
 */
function requireSpreadsheetId(raw: unknown): { id?: string; error?: string } {
  const id = parseSpreadsheetId(raw)
  if (!id) return { error: 'spreadsheet_id must be a valid Google Sheets spreadsheet id or a docs.google.com/spreadsheets link' }
  return { id }
}

function isValueMatrix(value: unknown): value is (string | number | boolean | null)[][] {
  return Array.isArray(value) && value.length > 0 && value.every(row =>
    Array.isArray(row) && row.length > 0 && row.every(cell =>
      cell === null || typeof cell === 'string' || typeof cell === 'number' || typeof cell === 'boolean',
    ),
  )
}

const googleSheetsConnector: ConnectorDefinition = {
  key: 'google_sheets',
  name: 'Google Sheets',
  operations: {
    read_rows: {
      name: 'Read Rows',
      description: 'Read rows from a spreadsheet range',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = ctx.auth.accessToken
        if (!token) return { data: null, error: 'Google OAuth2 access token is required' }

        const { spreadsheet_id, range, major_dimension } = input
        if (typeof spreadsheet_id !== 'string' || !spreadsheet_id.trim() || typeof range !== 'string' || !range.trim()) return { data: null, error: 'spreadsheet_id and range are required' }
        const sheet = requireSpreadsheetId(spreadsheet_id)
        if (sheet.error) return { data: null, error: sheet.error }
        if (major_dimension !== undefined && major_dimension !== 'ROWS' && major_dimension !== 'COLUMNS') return { data: null, error: 'major_dimension must be ROWS or COLUMNS' }

        const params = new URLSearchParams({ range: String(range) })
        if (major_dimension) params.set('majorDimension', String(major_dimension))

        try {
          const response = await fetchWithoutRedirects(
            `https://sheets.googleapis.com/v4/spreadsheets/${sheet.id}/values/${encodeURIComponent(String(range))}?${params.toString()}`,
            {
              method: 'GET',
              headers: { Authorization: `Bearer ${token}` },
              signal: ctx.signal ?? AbortSignal.timeout(30000),
            },
          )
          const data = await readBoundedJson(response) as Record<string, unknown>
          if (!response.ok) {
            const errObj = data.error as Record<string, unknown> | undefined
            const msg = errObj?.message as string | undefined
            return { data, error: msg || `Google Sheets API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { rows: data.values || [], range: data.range, majorDimension: data.majorDimension } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Google Sheets request failed' }
        }
      },
    },
    append_row: {
      name: 'Append Row',
      description: 'Append rows to a spreadsheet. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = ctx.auth.accessToken
        if (!token) return { data: null, error: 'Google OAuth2 access token is required' }

        const { spreadsheet_id, range, values, insert_data_option } = input
        if (typeof spreadsheet_id !== 'string' || !spreadsheet_id.trim() || typeof range !== 'string' || !range.trim()) return { data: null, error: 'spreadsheet_id and range are required' }
        const sheet = requireSpreadsheetId(spreadsheet_id)
        if (sheet.error) return { data: null, error: sheet.error }
        if (!isValueMatrix(values)) return { data: null, error: 'values must be a non-empty two-dimensional array of string, number, boolean, or null cells' }
        if (insert_data_option !== undefined && insert_data_option !== 'INSERT_ROWS' && insert_data_option !== 'OVERWRITE') return { data: null, error: 'insert_data_option must be INSERT_ROWS or OVERWRITE' }

        const params = new URLSearchParams({
          valueInputOption: 'USER_ENTERED',
          insertDataOption: String(insert_data_option || 'INSERT_ROWS'),
          ...(range ? { range: String(range) } : {}),
        })

        try {
          const response = await fetchWithoutRedirects(
            `https://sheets.googleapis.com/v4/spreadsheets/${sheet.id}/values/${encodeURIComponent(String(range))}:append?${params.toString()}`,
            {
              method: 'POST',
              headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
              body: JSON.stringify({ values }),
              signal: ctx.signal ?? AbortSignal.timeout(30000),
            },
          )
          const data = await readBoundedJson(response) as Record<string, unknown>
          if (!response.ok) {
            const errObj = data.error as Record<string, unknown> | undefined
            const msg = errObj?.message as string | undefined
            return { data, error: msg || `Google Sheets API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { updatedRange: (data.updates as Record<string, unknown>)?.updatedRange, updatedRows: (data.updates as Record<string, unknown>)?.updatedRows } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Google Sheets request failed' }
        }
      },
    },
    update_cells: {
      name: 'Update Cells',
      description: 'Update values in a range. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = ctx.auth.accessToken
        if (!token) return { data: null, error: 'Google OAuth2 access token is required' }

        const { spreadsheet_id, range, values } = input
        if (typeof spreadsheet_id !== 'string' || !spreadsheet_id.trim() || typeof range !== 'string' || !range.trim()) return { data: null, error: 'spreadsheet_id and range are required' }
        const sheet = requireSpreadsheetId(spreadsheet_id)
        if (sheet.error) return { data: null, error: sheet.error }
        if (!isValueMatrix(values)) return { data: null, error: 'values must be a non-empty two-dimensional array of string, number, boolean, or null cells' }

        try {
          const response = await fetchWithoutRedirects(
            `https://sheets.googleapis.com/v4/spreadsheets/${sheet.id}/values/${encodeURIComponent(String(range))}?valueInputOption=USER_ENTERED`,
            {
              method: 'PUT',
              headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
              body: JSON.stringify({ values }),
              signal: ctx.signal ?? AbortSignal.timeout(30000),
            },
          )
          const data = await readBoundedJson(response) as Record<string, unknown>
          if (!response.ok) {
            const errObj = data.error as Record<string, unknown> | undefined
            const msg = errObj?.message as string | undefined
            return { data, error: msg || `Google Sheets API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { updatedRange: data.updatedRange, updatedRows: data.updatedRows } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Google Sheets request failed' }
        }
      },
    },
    get_sheet_info: {
      name: 'Get Sheet Info',
      description: 'Get spreadsheet metadata and sheet names',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = ctx.auth.accessToken
        if (!token) return { data: null, error: 'Google OAuth2 access token is required' }

        const { spreadsheet_id } = input
        if (!spreadsheet_id) return { data: null, error: 'spreadsheet_id is required' }
        const sheet = requireSpreadsheetId(spreadsheet_id)
        if (sheet.error) return { data: null, error: sheet.error }

        try {
          const response = await fetchWithoutRedirects(
            `https://sheets.googleapis.com/v4/spreadsheets/${sheet.id}`,
            {
              method: 'GET',
              headers: { Authorization: `Bearer ${token}` },
              signal: ctx.signal ?? AbortSignal.timeout(30000),
            },
          )
          const data = await readBoundedJson(response) as Record<string, unknown>
          if (!response.ok) {
            return { data, error: `Google Sheets API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          const sheets = ((data.sheets || []) as Record<string, unknown>[]).map((s) => {
            const props = s.properties as Record<string, unknown> | undefined
            const grid = props?.gridProperties as Record<string, unknown> | undefined
            return {
              sheetId: props?.sheetId,
              title: props?.title,
              rowCount: grid?.rowCount,
              colCount: grid?.columnCount,
            }
          })
          const dataProps = data.properties as Record<string, unknown> | undefined
          return { data: { title: dataProps?.title, sheets, locale: dataProps?.locale } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Google Sheets request failed' }
        }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    if (!ctx.auth.accessToken) return false
    try {
      const response = await fetchWithoutRedirects('https://www.googleapis.com/drive/v3/about?fields=user', {
        headers: { Authorization: `Bearer ${ctx.auth.accessToken}` },
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) {
      recordProbeFailure('google_sheets', probeError)
      return false
    }
  },
}

export default googleSheetsConnector
