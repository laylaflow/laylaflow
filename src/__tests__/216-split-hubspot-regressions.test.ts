import { afterEach, describe, expect, it } from 'bun:test'
import splitConnector from '@/services/connectors/split'
import hubspotConnector from '@/services/connectors/hubspot'
import hubspotDealsConnector from '@/services/connectors/hubspot-deals'
import type { ConnectorContext } from '@/services/connectors/types'

const originalFetch = globalThis.fetch
const ctx = (auth: Record<string, unknown> = {}): ConnectorContext => ({
  auth: { type: 'api_key', ...auth } as ConnectorContext['auth'],
  env: {},
})

afterEach(() => {
  globalThis.fetch = originalFetch
})

describe('Split Admin API contract regressions', () => {
  it('updates a feature flag definition through the documented environment-scoped JSON Patch endpoint', async () => {
    let requestedUrl = ''
    let requestedInit: RequestInit | undefined
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      requestedUrl = String(input)
      requestedInit = init
      return new Response(JSON.stringify({ name: 'checkout_v2', killed: true }), { status: 200 })
    }) as unknown as typeof fetch

    const patch = [{ op: 'replace', path: '/killed', value: true }]
    const result = await splitConnector.operations.update_split.execute(
      ctx({ apiKey: 'split-admin-key', workspace_id: 'workspace-1' }),
      { name: 'checkout_v2', environment_id: 'Production', patch },
    )

    expect(result.error).toBeUndefined()
    expect(requestedUrl).toBe('https://api.split.io/internal/api/v2/splits/ws/workspace-1/checkout_v2/environments/Production')
    expect(requestedInit?.method).toBe('PATCH')
    expect(JSON.parse(String(requestedInit?.body))).toEqual(patch)
    expect((requestedInit?.headers as Record<string, string>).Authorization).toBe('Bearer split-admin-key')
  })

  it('rejects unsupported JSON Patch operations before making a request', async () => {
    let called = false
    globalThis.fetch = (async () => {
      called = true
      return new Response('{}', { status: 200 })
    }) as unknown as typeof fetch

    const result = await splitConnector.operations.update_split.execute(
      ctx({ apiKey: 'split-admin-key', workspace_id: 'workspace-1' }),
      { name: 'checkout_v2', environment_id: 'Production', patch: [{ op: 'copy', path: '/killed', from: '/name' }] },
    )

    expect(result.error).toMatch(/valid JSON Patch/)
    expect(called).toBe(false)
  })

  it('requires an environment and submits a documented KILL change request', async () => {
    let requestedUrl = ''
    let requestedMethod = ''
    let requestBody: Record<string, unknown> = {}
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      requestedUrl = String(input)
      requestedMethod = String(init?.method)
      requestBody = JSON.parse(String(init?.body))
      return new Response(JSON.stringify({ id: 'cr-1', status: 'AWAITING' }), { status: 200 })
    }) as unknown as typeof fetch

    const missingEnvironment = await splitConnector.operations.kill_split.execute(
      ctx({ apiKey: 'split-admin-key', workspace_id: 'workspace-1' }),
      { name: 'checkout_v2' },
    )
    expect(missingEnvironment.error).toMatch(/environment_id/)
    expect(requestedUrl).toBe('')

    const result = await splitConnector.operations.kill_split.execute(
      ctx({ apiKey: 'split-admin-key', workspace_id: 'workspace-1' }),
      { name: 'checkout_v2', environment_id: 'Production' },
    )
    expect(result.error).toBeUndefined()
    expect(requestedMethod).toBe('POST')
    expect(requestedUrl).toBe('https://api.split.io/internal/api/v2/changeRequests/ws/workspace-1/environments/Production')
    expect(requestBody).toMatchObject({
      split: { name: 'checkout_v2' },
      operationType: 'KILL',
      title: 'Kill checkout_v2',
    })
    expect(result.data).toMatchObject({ changeRequestId: 'cr-1', status: 'AWAITING', operationType: 'KILL' })
  })
})

describe('HubSpot bearer-only authentication regressions', () => {
  it('never places a HubSpot credential in a hapikey query parameter', async () => {
    let requestedUrl = ''
    let authorization = ''
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      requestedUrl = String(input)
      authorization = new Headers(init?.headers).get('authorization') || ''
      return new Response(JSON.stringify({ results: [], paging: {} }), { status: 200 })
    }) as unknown as typeof fetch

    const result = await hubspotDealsConnector.operations.list_deals.execute(
      ctx({ apiKey: 'private-app-token' }),
      { limit: 5 },
    )

    expect(result.error).toBeUndefined()
    expect(new URL(requestedUrl).searchParams.has('hapikey')).toBe(false)
    expect(authorization).toBe('Bearer private-app-token')
  })

  it('rejects array-shaped deal properties before sending an update', async () => {
    let called = false
    globalThis.fetch = (async () => {
      called = true
      return new Response('{}', { status: 200 })
    }) as unknown as typeof fetch

    const result = await hubspotDealsConnector.operations.update_deal.execute(
      ctx({ apiKey: 'private-app-token' }),
      { deal_id: '123', properties: ['not', 'an', 'object'] },
    )

    expect(result.error).toMatch(/properties.*object/)
    expect(called).toBe(false)
  })

  it('looks up contacts by email using the CRM object idProperty path', async () => {
    let requestedUrl = ''
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      requestedUrl = String(input)
      return new Response(JSON.stringify({ id: 'contact-1', properties: { email: 'person@example.com' } }), { status: 200 })
    }) as unknown as typeof fetch

    const result = await hubspotConnector.operations.get_contact.execute(
      ctx({ apiKey: 'private-app-token' }),
      { email: 'person@example.com' },
    )

    expect(result.error).toBeUndefined()
    const url = new URL(requestedUrl)
    expect(url.pathname).toBe('/crm/v3/objects/contacts/person%40example.com')
    expect(url.searchParams.get('idProperty')).toBe('email')
    expect(url.searchParams.has('q')).toBe(false)
  })

  it('rejects array-shaped core HubSpot deal properties before sending an update', async () => {
    let called = false
    globalThis.fetch = (async () => {
      called = true
      return new Response('{}', { status: 200 })
    }) as unknown as typeof fetch

    const result = await hubspotConnector.operations.update_deal.execute(
      ctx({ apiKey: 'private-app-token' }),
      { deal_id: '123', properties: [] },
    )

    expect(result.error).toMatch(/properties object/)
    expect(called).toBe(false)
  })
})
