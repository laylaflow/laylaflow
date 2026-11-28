import { afterEach, describe, expect, it } from 'bun:test'
import hubspotConnector from '@/services/connectors/hubspot'

const originalFetch = globalThis.fetch
afterEach(() => { globalThis.fetch = originalFetch })
const ctx = { auth: { type: 'api_key' as const, apiKey: 'pat-test' }, env: {} }

function stubHubSpot(payload: unknown) {
  const calls: string[] = []
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    calls.push(String(input))
    return new Response(JSON.stringify(payload), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }) as typeof fetch
  return calls
}

describe('HubSpot list_deals cursor pagination', () => {
  it('returns the next cursor and sends a supplied cursor on the next page', async () => {
    const first = stubHubSpot({ results: [{ id: 'deal-1' }], paging: { next: { after: 'cursor-2' } } })
    const firstResult = await hubspotConnector.operations.list_deals.execute(ctx, { limit: 50 })
    expect(new URL(first[0]).searchParams.get('limit')).toBe('50')
    expect(firstResult.data).toEqual({ deals: [{ id: 'deal-1' }], hasMore: true, nextCursor: 'cursor-2' })

    const second = stubHubSpot({ results: [{ id: 'deal-2' }] })
    const secondResult = await hubspotConnector.operations.list_deals.execute(ctx, { limit: 50, after: 'cursor-2' })
    expect(new URL(second[0]).searchParams.get('after')).toBe('cursor-2')
    expect(secondResult.data).toEqual({ deals: [{ id: 'deal-2' }], hasMore: false, nextCursor: undefined })
  })

  it('does not report more pages for a null or empty continuation cursor', async () => {
    for (const after of [null, '']) {
      stubHubSpot({ results: [], paging: { next: { after } } })
      const result = await hubspotConnector.operations.list_deals.execute(ctx, {})
      expect(result.data).toEqual({ deals: [], hasMore: false, nextCursor: undefined })
    }
  })
})
