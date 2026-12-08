/**
 * Google Sheets connector spreadsheet-id guard (AUDIT L-4 fix).
 *
 * The connector interpolates spreadsheet_id into the API path. It now goes
 * through parseSpreadsheetId, so a crafted value ("..", "?", "/") cannot
 * inject path or query segments into a request that carries the user's
 * OAuth bearer token. Rejection happens before any network call.
 */

import { describe, it, expect } from 'bun:test'
import googleSheetsConnector from '@/services/connectors/google-sheets'
import type { ConnectorContext } from '@/services/connectors/types'

const ctx = { auth: { accessToken: 'test-token' }, signal: undefined } as unknown as ConnectorContext

function op(name: string) {
  const operation = (googleSheetsConnector.operations as Record<string, { execute: (ctx: ConnectorContext, input: Record<string, unknown>) => Promise<{ data: unknown; error?: string }> }>)[name]
  if (!operation) throw new Error(`missing operation ${name}`)
  return operation
}

describe('google sheets spreadsheet_id guard', () => {
  const evil = ['../../other/endpoint', 'id? steal=1', 'a'.repeat(9), 'has space']

  for (const value of evil) {
    it(`read_rows rejects spreadsheet_id ${JSON.stringify(value.slice(0, 24))}`, async () => {
      const res = await op('read_rows').execute(ctx, { spreadsheet_id: value, range: 'A1:B2' })
      expect(res.error).toContain('spreadsheet_id must be a valid Google Sheets spreadsheet id')
    })
  }

  it('rejects an empty spreadsheet_id with the required-field error', async () => {
    const res = await op('read_rows').execute(ctx, { spreadsheet_id: '', range: 'A1:B2' })
    expect(res.error).toBe('spreadsheet_id and range are required')
  })

  it('append_row, update_cells and get_sheet_info reject malformed ids', async () => {
    expect((await op('append_row').execute(ctx, { spreadsheet_id: 'x/y?z', range: 'A1', values: [[1]] })).error).toContain('spreadsheet_id must be')
    expect((await op('update_cells').execute(ctx, { spreadsheet_id: 'x/y?z', range: 'A1', values: [[1]] })).error).toContain('spreadsheet_id must be')
    expect((await op('get_sheet_info').execute(ctx, { spreadsheet_id: 'x/y?z' })).error).toContain('spreadsheet_id must be')
  })

  it('accepts a well-formed id without triggering the guard error', async () => {
    // A valid id passes the guard; the operation would then attempt the real
    // API call, which this test does not perform — so assert via the guard's
    // own acceptance path through parseSpreadsheetId semantics.
    const { parseSpreadsheetId } = await import('@/lib/spreadsheet-id')
    expect(parseSpreadsheetId('1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms')).not.toBeNull()
    expect(parseSpreadsheetId('https://docs.google.com/spreadsheets/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms/edit')).toBe('1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms')
  })
})
