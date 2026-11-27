import { afterEach, describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import dockerHubConnector from '@/services/connectors/docker-hub'
import type { ConnectorContext } from '@/services/connectors/types'

const originalFetch = globalThis.fetch
afterEach(() => { globalThis.fetch = originalFetch })

function mockFetch(handler: (url: string, init: RequestInit) => Response) {
  const calls: { url: string; init: RequestInit }[] = []
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init: init ?? {} })
    return handler(String(input), init ?? {})
  }) as unknown as typeof fetch
  return calls
}
const ctx = (auth: Record<string, unknown>) => ({ auth, env: {} }) as unknown as ConnectorContext
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

describe('Baserow connection test', () => {
  // Baserow calls go through the public-host guard (DNS lookup), so the contract is checked on the source here.
  const source = readFileSync('src/services/connectors/baserow.ts', 'utf8')
  it('uses the documented database-token check route with the Token scheme, and workspaces for a JWT', () => {
    expect(source).toContain("'/api/database/tokens/check/'")
    expect(source).toContain("'/api/workspaces/'")
    expect(source).toContain("scheme === 'Token'")
    expect(source).toContain("recordProbeFailure('baserow'")
  })
  it('is read-only and needs a token and base URL', () => {
    const probe = source.slice(source.indexOf('async testConnection'))
    expect(probe).toContain("method: 'GET'")
    expect(probe).not.toMatch(/method: '(POST|PUT|PATCH|DELETE)'/)
    expect(probe).toContain('Baserow token and base URL are required')
  })
})

describe('Docker Hub', () => {
  it('exchanges username + access token for a bearer token before calling the API', async () => {
    const calls = mockFetch(url => (url.endsWith('/v2/auth/token') ? json({ access_token: 'jwt-123' }) : json({ results: [] })))
    const result = await dockerHubConnector.operations.list_repositories.execute(ctx({ username: 'me', accessToken: 'pat' }), { namespace: 'me' })
    expect(result.error).toBeUndefined()
    expect(calls[0].url).toBe('https://hub.docker.com/v2/auth/token')
    expect(JSON.parse(String(calls[0].init.body))).toEqual({ identifier: 'me', secret: 'pat' })
    expect((calls[1].init.headers as Record<string, string>).Authorization).toBe('Bearer jwt-123')
  })
  it('connection test is the successful exchange, and needs a username', async () => {
    mockFetch(url => (url.endsWith('/v2/auth/token') ? json({ access_token: 'jwt' }) : json({})))
    expect(await dockerHubConnector.testConnection!(ctx({ username: 'me', accessToken: 'pat' }))).toBe(true)
    mockFetch(() => json({ error: { message: 'unauthorized' } }, 401))
    expect(await dockerHubConnector.testConnection!(ctx({ username: 'me', accessToken: 'wrong' }))).toBe(false)
    expect(await dockerHubConnector.testConnection!(ctx({ accessToken: 'pat' }))).toBe(false)
  })
  it('still sends a pasted bearer token as-is when no username is saved', async () => {
    const calls = mockFetch(() => json({ results: [] }))
    await dockerHubConnector.operations.list_repositories.execute(ctx({ accessToken: 'ready-made' }), { namespace: 'me' })
    expect(calls.length).toBe(1)
    expect((calls[0].init.headers as Record<string, string>).Authorization).toBe('Bearer ready-made')
  })
})
