import { describe, expect, test } from 'bun:test'
import { GET as protectedResource } from '@/app/.well-known/oauth-protected-resource/route'
import { GET as authServer } from '@/app/.well-known/oauth-authorization-server/route'
import { POST as register } from '@/app/api/v1/oauth-server/register/route'
import { POST as token } from '@/app/api/v1/oauth-server/token/route'
import { POST as mcp } from '@/app/api/v1/mcp/route'
import { NextRequest } from 'next/server'

const base = 'https://app.example.test'
const jsonReq = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  new Request(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) })

describe('discovery documents', () => {
  test('describe the real endpoints, S256 only, public clients only', async () => {
    const prev = process.env.NEXT_PUBLIC_APP_URL
    process.env.NEXT_PUBLIC_APP_URL = base
    try {
      const as = await (authServer(new Request(`${base}/.well-known/oauth-authorization-server`))).json()
      expect(as.issuer).toBe(base)
      expect(as.authorization_endpoint).toBe(`${base}/connect/authorize`)
      expect(as.token_endpoint).toBe(`${base}/api/v1/oauth-server/token`)
      expect(as.registration_endpoint).toBe(`${base}/api/v1/oauth-server/register`)
      expect(as.code_challenge_methods_supported).toEqual(['S256'])
      expect(as.token_endpoint_auth_methods_supported).toEqual(['none'])
      const pr = await (protectedResource(new Request(`${base}/.well-known/oauth-protected-resource`))).json()
      expect(pr.resource).toBe(`${base}/api/v1/mcp`)
      expect(pr.authorization_servers).toEqual([base])
      expect(pr.scopes_supported).toContain('workflows:write')
      expect(pr.scopes_supported).not.toContain('credentials:write')
    } finally {
      if (prev === undefined) delete process.env.NEXT_PUBLIC_APP_URL; else process.env.NEXT_PUBLIC_APP_URL = prev
    }
  })
})

describe('open endpoints', () => {
  test('register refuses unsafe redirects without touching the database', async () => {
    const res = await register(jsonReq('/api/v1/oauth-server/register', { redirect_uris: ['http://evil.example/cb'] }))
    expect(res.status).toBe(400)
    expect((await res.json()).error).toBe('invalid_redirect_uri')
    expect(res.headers.get('cache-control')).toBe('no-store')
  })
  test('token refuses unknown grant types and incomplete requests in OAuth error format', async () => {
    const a = await token(jsonReq('/api/v1/oauth-server/token', { grant_type: 'password' }))
    expect(a.status).toBe(400)
    expect((await a.json()).error).toBe('unsupported_grant_type')
    const b = await token(new Request(`${base}/api/v1/oauth-server/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'grant_type=authorization_code' }))
    expect(b.status).toBe(400)
    expect((await b.json()).error).toBe('invalid_request')
  })
})

describe('MCP endpoint sign-in hint', () => {
  test('an unauthenticated call is told where the sign-in metadata is', async () => {
    const prev = process.env.NEXT_PUBLIC_APP_URL
    process.env.NEXT_PUBLIC_APP_URL = base
    try {
      const res = await mcp(new NextRequest(`${base}/api/v1/mcp`, { method: 'POST', body: '{}' }), { params: Promise.resolve({}) })
      expect(res.status).toBe(401)
      expect(res.headers.get('www-authenticate')).toBe(`Bearer resource_metadata="${base}/.well-known/oauth-protected-resource"`)
    } finally {
      if (prev === undefined) delete process.env.NEXT_PUBLIC_APP_URL; else process.env.NEXT_PUBLIC_APP_URL = prev
    }
  })
})

describe('approval is for people only', () => {
  test('both authorize handlers refuse a service token before doing anything', async () => {
    const { readFileSync } = await import('node:fs')
    const src = readFileSync('src/app/api/v1/oauth-server/authorize/route.ts', 'utf8')
    expect(src).toContain('ctx.apiTokenId ?')
    const handlers = src.split(/async (?:GET|POST)\(/).slice(1)
    expect(handlers.length).toBe(2)
    for (const h of handlers) expect(h.indexOf('refuseNonPerson(ctx)')).toBeGreaterThan(-1)
  })
})
