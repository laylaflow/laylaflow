import { afterEach, describe, expect, it } from 'bun:test'
import airtableConnector from '@/services/connectors/airtable'

const originalFetch = globalThis.fetch
afterEach(() => { globalThis.fetch = originalFetch })
const ctx = { auth: { type: 'api_key' as const, apiKey: 'pat_test' }, env: {} }
const baseId = 'app12345678901234'

function stubAirtable(payload: unknown = { records: [] }) {
  const calls: Array<{ url: string; init?: RequestInit }> = []
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init })
    return new Response(JSON.stringify(payload), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }) as unknown as typeof fetch
  return calls
}

describe('Airtable connector path and query contracts', () => {
  it('assigns each sort entry its own index and encodes table names', async () => {
    const calls = stubAirtable()
    await airtableConnector.operations.list_records.execute(ctx, {
      base_id: baseId, table: 'Orders & Returns', sort: [
        { field: 'Created', direction: 'desc' }, { field: 'Name', direction: 'asc' },
      ],
    })
    const url = new URL(calls[0].url)
    expect(url.pathname).toBe('/v0/app12345678901234/Orders%20%26%20Returns')
    expect(url.searchParams.get('sort[0][field]')).toBe('Created')
    expect(url.searchParams.get('sort[0][direction]')).toBe('desc')
    expect(url.searchParams.get('sort[1][field]')).toBe('Name')
    expect(url.searchParams.get('sort[1][direction]')).toBe('asc')
  })

  it('rejects malformed base IDs, sort directions, and record path separators before network calls', async () => {
    let called = false
    globalThis.fetch = (async () => { called = true; return new Response('{}') }) as unknown as typeof fetch
    const badBase = await airtableConnector.operations.list_records.execute(ctx, { base_id: 'app/attacker', table: 'Orders' })
    const badSort = await airtableConnector.operations.list_records.execute(ctx, { base_id: baseId, table: 'Orders', sort: [{ field: 'Name', direction: 'sideways' }] })
    const badRecord = await airtableConnector.operations.update_record.execute(ctx, { base_id: baseId, table: 'Orders', record_id: 'rec/other', fields: { Name: 'x' } })
    expect(badBase.error).toBe('base_id must be a valid Airtable base identifier')
    expect(badSort.error).toBe('sort direction must be asc or desc')
    expect(badRecord.error).toBe('record_id must be a valid Airtable record identifier')
    expect(called).toBe(false)
  })

  it('requires object fields for create and update operations', async () => {
    let called = false
    globalThis.fetch = (async () => { called = true; return new Response('{}') }) as unknown as typeof fetch
    const create = await airtableConnector.operations.create_record.execute(ctx, { base_id: baseId, table: 'Orders', fields: [] })
    const update = await airtableConnector.operations.update_record.execute(ctx, { base_id: baseId, table: 'Orders', record_id: 'rec123', fields: null })
    expect(create.error).toBe('fields must be a JSON object')
    expect(update.error).toBe('fields must be a JSON object')
    expect(called).toBe(false)
  })
})
