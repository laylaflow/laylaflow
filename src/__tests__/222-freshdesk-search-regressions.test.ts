import { afterEach, describe, expect, it } from 'bun:test'
import freshdeskConnector from '@/services/connectors/freshdesk-tickets'
import type { ConnectorContext } from '@/services/connectors/types'

const originalFetch = globalThis.fetch
const ctx: ConnectorContext = {
  auth: { type: 'api_key', apiKey: 'freshdesk-api-key' } as ConnectorContext['auth'],
  env: {},
}

afterEach(() => {
  globalThis.fetch = originalFetch
})

describe('Freshdesk ticket search endpoint regressions', () => {
  it('uses /search/tickets and the documented query DSL for status and priority filters', async () => {
    let requestedUrl = ''
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      requestedUrl = String(input)
      return new Response(JSON.stringify({ results: [{ id: 10, status: 2, priority: 4 }], total: 1 }), { status: 200 })
    }) as unknown as typeof fetch

    const result = await freshdeskConnector.operations.list_tickets.execute(ctx, {
      subdomain: 'acme',
      status: 2,
      priority: 4,
    })

    expect(result.error).toBeUndefined()
    const url = new URL(requestedUrl)
    expect(url.pathname).toBe('/api/v2/search/tickets')
    expect(url.searchParams.get('query')).toBe('"(status:2) AND (priority:4)"')
    expect(url.searchParams.get('page')).toBe('1')
    expect(url.searchParams.has('filter')).toBe(false)
    expect(result.data).toMatchObject({ tickets: [{ id: 10 }], total: 1, nextPage: null })
  })

  it('keeps list-only company, requester, email, and ordering filters on /tickets', async () => {
    let requestedUrl = ''
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      requestedUrl = String(input)
      return new Response(JSON.stringify([{ id: 11 }]), { status: 200 })
    }) as unknown as typeof fetch

    const result = await freshdeskConnector.operations.list_tickets.execute(ctx, {
      subdomain: 'acme',
      company_id: '12',
      requester_id: '34',
      email: 'ada@example.com',
      order_by: 'updated_at',
      order_type: 'desc',
    })

    expect(result.error).toBeUndefined()
    const url = new URL(requestedUrl)
    expect(url.pathname).toBe('/api/v2/tickets')
    expect(url.searchParams.get('company_id')).toBe('12')
    expect(url.searchParams.get('requester_id')).toBe('34')
    expect(url.searchParams.get('email')).toBe('ada@example.com')
    expect(url.searchParams.get('order_type')).toBe('desc')
  })

  it('rejects list-only filters combined with search expressions before making a request', async () => {
    let called = false
    globalThis.fetch = (async () => {
      called = true
      return new Response('{}', { status: 200 })
    }) as unknown as typeof fetch

    const result = await freshdeskConnector.operations.list_tickets.execute(ctx, {
      subdomain: 'acme',
      status: 2,
      company_id: '12',
    })

    expect(result.error).toMatch(/list filters/)
    expect(called).toBe(false)
  })

  it('limits search pagination to the supported ten pages', async () => {
    let called = false
    globalThis.fetch = (async () => {
      called = true
      return new Response('{}', { status: 200 })
    }) as unknown as typeof fetch

    const result = await freshdeskConnector.operations.list_tickets.execute(ctx, {
      subdomain: 'acme',
      filter_query: "tag:'vip'",
      page: 11,
    })

    expect(result.error).toMatch(/pages 1–10/)
    expect(called).toBe(false)
  })
})
