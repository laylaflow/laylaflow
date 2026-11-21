import { afterEach, describe, expect, it } from 'bun:test'
import mondayConnector from '@/services/connectors/monday'
import mondayUpdatesConnector from '@/services/connectors/monday-updates'
import type { ConnectorContext } from '@/services/connectors/types'

const originalFetch = globalThis.fetch
const apiKeyContext = (): ConnectorContext => ({
  auth: { type: 'api_key', apiKey: 'monday-personal-token' } as ConnectorContext['auth'],
  env: {},
})
const oauthContext = (): ConnectorContext => ({
  auth: { type: 'oauth2', accessToken: 'monday-oauth-token' } as ConnectorContext['auth'],
  env: {},
})

afterEach(() => {
  globalThis.fetch = originalFetch
})

describe('Monday.com GraphQL authentication and ID regressions', () => {
  it('sends personal API tokens verbatim and pins the current API version', async () => {
    let authorization = ''
    let apiVersion = ''
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers)
      authorization = headers.get('authorization') || ''
      apiVersion = headers.get('api-version') || ''
      return new Response(JSON.stringify({ data: { boards: [] } }), { status: 200 })
    }) as unknown as typeof fetch

    const result = await mondayConnector.operations.list_boards.execute(apiKeyContext(), { limit: 10 })

    expect(result.error).toBeUndefined()
    expect(authorization).toBe('monday-personal-token')
    expect(apiVersion).toBe('2026-10')
  })

  it('uses Bearer only for OAuth access tokens', async () => {
    let authorization = ''
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      authorization = new Headers(init?.headers).get('authorization') || ''
      return new Response(JSON.stringify({ data: { boards: [] } }), { status: 200 })
    }) as unknown as typeof fetch

    await mondayConnector.operations.list_boards.execute(oauthContext(), { limit: 10 })

    expect(authorization).toBe('Bearer monday-oauth-token')
  })

  it('uses GraphQL ID scalars and preserves large board identifiers as strings', async () => {
    const requests: Array<{ query: string; variables: Record<string, unknown> }> = []
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      requests.push(JSON.parse(String(init?.body)))
      return new Response(JSON.stringify({ data: { boards: [] } }), { status: 200 })
    }) as unknown as typeof fetch

    const boardId = '9876543210987654321'
    const result = await mondayConnector.operations.list_items.execute(apiKeyContext(), { board_id: boardId, limit: 20 })

    expect(result.error).toBeUndefined()
    expect(requests[0].query).toContain('$boardId: [ID!]!')
    expect(requests[0].variables).toEqual({ boardId: [boardId], limit: 20 })
  })

  it('uses the same personal-token auth and ID scalar rules in Monday Updates', async () => {
    let authorization = ''
    let request: { query: string; variables: Record<string, unknown> } | null = null
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      authorization = new Headers(init?.headers).get('authorization') || ''
      request = JSON.parse(String(init?.body))
      return new Response(JSON.stringify({ data: { create_update: { id: 'update-1' } } }), { status: 200 })
    }) as unknown as typeof fetch

    const result = await mondayUpdatesConnector.operations.create_update.execute(
      apiKeyContext(),
      { item_id: '9876543210987654321', body: 'Progress update' },
    )

    expect(result.error).toBeUndefined()
    expect(authorization).toBe('monday-personal-token')
    expect((request as unknown as { query: string }).query).toContain('$itemId: ID!')
    expect((request as unknown as { variables: Record<string, unknown> }).variables).toEqual({
      itemId: '9876543210987654321',
      body: 'Progress update',
    })
  })

  it('does not report a successful connection when GraphQL returns an error payload with HTTP 200', async () => {
    globalThis.fetch = (async () => new Response(JSON.stringify({
      errors: [{ message: 'Invalid token' }],
    }), { status: 200 })) as unknown as typeof fetch

    expect(await mondayConnector.testConnection!(apiKeyContext())).toBe(false)
  })
})
