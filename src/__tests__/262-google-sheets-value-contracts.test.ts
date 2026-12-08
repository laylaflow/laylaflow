import { afterEach, describe, expect, it } from 'bun:test'
import googleSheetsConnector from '@/services/connectors/google-sheets'

const originalFetch = globalThis.fetch
afterEach(() => { globalThis.fetch = originalFetch })
const ctx = { auth: { type: 'oauth2' as const, accessToken: 'google-test-token' }, env: {} }
const spreadsheetId = '1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789'

function stubGoogle(payload: unknown = { values: [['a']] }) {
  const calls: Array<{ url: string; init?: RequestInit }> = []
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init })
    return new Response(JSON.stringify(payload), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }) as unknown as typeof fetch
  return calls
}

describe('Google Sheets input contracts', () => {
  it('uses the range path parameter without a duplicate range query parameter', async () => {
    const calls = stubGoogle()
    await googleSheetsConnector.operations.read_rows.execute(ctx, { spreadsheet_id: spreadsheetId, range: "Sheet 1!A1:B5", major_dimension: 'ROWS' })
    const url = new URL(calls[0].url)
    expect(url.pathname).toContain('/values/Sheet%201!A1%3AB5')
    expect(url.searchParams.has('range')).toBe(false)
    expect(url.searchParams.get('majorDimension')).toBe('ROWS')
  })

  it('rejects invalid dimensions and insert behavior before making requests', async () => {
    let called = false
    globalThis.fetch = (async () => { called = true; return new Response('{}') }) as unknown as typeof fetch
    const dimension = await googleSheetsConnector.operations.read_rows.execute(ctx, { spreadsheet_id: spreadsheetId, range: 'Sheet1!A1', major_dimension: 'SIDEWAYS' })
    const option = await googleSheetsConnector.operations.append_row.execute(ctx, { spreadsheet_id: spreadsheetId, range: 'Sheet1!A1', values: [['x']], insert_data_option: 'DELETE' })
    expect(dimension.error).toBe('major_dimension must be ROWS or COLUMNS')
    expect(option.error).toBe('insert_data_option must be INSERT_ROWS or OVERWRITE')
    expect(called).toBe(false)
  })

  it('requires non-empty two-dimensional value matrices for append and update', async () => {
    let called = false
    globalThis.fetch = (async () => { called = true; return new Response('{}') }) as unknown as typeof fetch
    for (const values of [undefined, [], ['not-a-row'], [[]], [[{ nested: true }]], [[Number.NaN]], [[Number.POSITIVE_INFINITY]]]) {
      const append = await googleSheetsConnector.operations.append_row.execute(ctx, { spreadsheet_id: spreadsheetId, range: 'Sheet1!A1', values })
      const update = await googleSheetsConnector.operations.update_cells.execute(ctx, { spreadsheet_id: spreadsheetId, range: 'Sheet1!A1', values })
      expect(append.error).toBe('values must be a non-empty two-dimensional array of string, number, boolean, or null cells')
      expect(update.error).toBe('values must be a non-empty two-dimensional array of string, number, boolean, or null cells')
    }
    expect(called).toBe(false)
  })

  it('sends valid value matrices unchanged', async () => {
    const calls = stubGoogle({ updates: { updatedRange: 'Sheet1!A1:B1', updatedRows: 1 } })
    const values = [['Name', 'Count'], ['Layla', 3]]
    await googleSheetsConnector.operations.update_cells.execute(ctx, { spreadsheet_id: spreadsheetId, range: 'Sheet1!A1:B2', values })
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({ values })
  })
})
