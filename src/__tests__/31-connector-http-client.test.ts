import { describe, expect, it } from 'bun:test'
import { fetchWithoutRedirects } from '@/services/connectors/http-client'

describe('provider HTTP client', () => {
  it('blocks redirects for requests carrying credentials', async () => {
    const originalFetch = globalThis.fetch
    let redirectMode: RequestRedirect | undefined
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      redirectMode = init?.redirect
      return new Response(null, { status: 302, headers: { location: 'https://attacker.example/collect' } })
    }) as typeof fetch

    try {
      await expect(fetchWithoutRedirects('https://api.example.com/resource', {
        headers: { 'X-API-Key': 'test-only-placeholder' },
      })).rejects.toThrow(/redirects are blocked/i)
      expect(redirectMode).toBe('manual')
    } finally {
      globalThis.fetch = originalFetch
    }
  })
})
