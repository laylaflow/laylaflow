import { afterEach, describe, expect, it } from 'bun:test'
import salesforceConnector from '@/services/connectors/salesforce'

const originalFetch = globalThis.fetch
afterEach(() => { globalThis.fetch = originalFetch })

const ctx = {
  auth: { type: 'oauth2' as const, accessToken: 'salesforce-test-token' },
  env: { SALESFORCE_INSTANCE_URL: 'https://example.my.salesforce.com' },
}

describe('Salesforce SOQL query pagination', () => {
  it('exposes the continuation path when the first result batch is incomplete', async () => {
    let requestedUrl = ''
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      requestedUrl = String(input)
      return new Response(JSON.stringify({
        totalSize: 2501,
        done: false,
        nextRecordsUrl: '/services/data/v59.0/query/01gTEST-2000',
        records: [{ Id: '001000000000001' }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }) as unknown as typeof fetch

    const result = await salesforceConnector.operations.query.execute(ctx, { query: 'SELECT Id FROM Account' })
    expect(requestedUrl).toBe('https://example.my.salesforce.com/services/data/v59.0/query?q=SELECT%20Id%20FROM%20Account')
    expect(result.data).toEqual({
      records: [{ Id: '001000000000001' }],
      totalSize: 2501,
      done: false,
      nextRecordsUrl: '/services/data/v59.0/query/01gTEST-2000',
      hasMore: true,
    })
  })

  it('fetches the next batch using the provider continuation path without sending SOQL again', async () => {
    let requestedUrl = ''
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      requestedUrl = String(input)
      return new Response(JSON.stringify({
        totalSize: 2501, done: true, records: [{ Id: '001000000000002' }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }) as unknown as typeof fetch

    const result = await salesforceConnector.operations.query.execute(ctx, {
      next_records_url: '/services/data/v59.0/query/01gTEST-2000',
    })
    expect(requestedUrl).toBe('https://example.my.salesforce.com/services/data/v59.0/query/01gTEST-2000')
    expect(result.data).toEqual({
      records: [{ Id: '001000000000002' }],
      totalSize: 2501,
      done: true,
      nextRecordsUrl: undefined,
      hasMore: false,
    })
  })

  it('rejects absolute or foreign-host continuation URLs before making a request', async () => {
    let called = false
    globalThis.fetch = (async () => { called = true; return new Response('{}') }) as unknown as typeof fetch
    const result = await salesforceConnector.operations.query.execute(ctx, {
      next_records_url: 'https://attacker.example/steal-token',
    })
    expect(result.error).toBe('next_records_url must be a Salesforce query continuation path returned by a previous query')
    expect(called).toBe(false)
  })

  it('rejects a partial response without a valid continuation path', async () => {
    globalThis.fetch = (async () => new Response(JSON.stringify({
      totalSize: 3000, done: false, records: [],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })) as unknown as typeof fetch
    const result = await salesforceConnector.operations.query.execute(ctx, { query: 'SELECT Id FROM Account' })
    expect(result.error).toBe('Salesforce returned an invalid query continuation URL')
  })
})
