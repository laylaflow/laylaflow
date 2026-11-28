import { describe, expect, it } from 'bun:test'
import { testConnection } from '@/services/connectors/registry'
import type { ConnectorContext } from '@/services/connectors/types'

describe('Monday.com Updates connection probe', () => {
  it('sends the correct API token and version headers', async () => {
    const originalFetch = globalThis.fetch
    const captured: Headers[] = []
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      captured.push(new Headers(init?.headers))
      return new Response(JSON.stringify({ data: { me: { id: '1', name: 'Test' } } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }) as typeof fetch

    const context: ConnectorContext = {
      auth: { type: 'api_key', apiKey: 'monday-test-token' },
      env: {},
    }

    try {
      const result = await testConnection('monday_updates', context)
      expect(result.ok).toBe(true)
      expect(captured[0]?.get('authorization')).toBe('monday-test-token')
      expect(captured[0]?.get('api-version')).toBe('2026-10')
      expect(captured[0]?.get('content-type')).toBe('application/json')
    } finally {
      globalThis.fetch = originalFetch
    }
  })
})
