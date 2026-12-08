import { describe, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { NextRequest } from 'next/server'
import { requiredApiTokenScope } from '@/lib/api-token-scopes'
import { supabaseAdmin } from '@/lib/db'
import { CreateMcpServerSchema, UpdateMcpServerSchema } from '@/lib/validations'
import {
  MCP_SERVER_PUBLIC_COLUMNS, normalizeMcpServerUrl, planMcpServerUpdate, toPublicMcpServer,
  validateAuthHeaderName, validateMcpAuthShape, type McpServerCurrent,
} from '@/services/mcp-server-registry'

const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8')

describe('MCP server URL rules', () => {
  test('accepts public https URLs with a path and normalizes them', () => {
    expect(normalizeMcpServerUrl('https://mcp.example.com/mcp')).toBe('https://mcp.example.com/mcp')
    expect(normalizeMcpServerUrl('https://mcp.example.com')).toBe('https://mcp.example.com/')
  })

  test('rejects http, credentials, query strings, fragments and unparseable values', () => {
    for (const bad of [
      'http://mcp.example.com/mcp', 'https://user:pass@mcp.example.com', 'https://mcp.example.com/mcp?key=secret',
      'https://mcp.example.com/mcp#frag', 'not a url', 'ftp://mcp.example.com', '',
    ]) expect(() => normalizeMcpServerUrl(bad)).toThrow()
  })

  test('rejects private, loopback, link-local and metadata targets', () => {
    for (const bad of [
      'https://localhost/mcp', 'https://127.0.0.1/mcp', 'https://10.0.0.5/mcp', 'https://192.168.1.10/mcp',
      'https://172.16.0.1/mcp', 'https://169.254.169.254/latest', 'https://[::1]/mcp', 'https://metadata.google.internal/',
    ]) expect(() => normalizeMcpServerUrl(bad)).toThrow()
  })

  test('rejects URLs longer than the stored limit', () => {
    expect(() => normalizeMcpServerUrl(`https://mcp.example.com/${'a'.repeat(500)}`)).toThrow('too long')
  })
})

describe('credential header rules', () => {
  test('accepts ordinary API key header names', () => {
    for (const ok of ['X-API-Key', 'X-Auth-Token', 'Api-Key', 'x-custom-123']) expect(validateAuthHeaderName(ok)).toBeNull()
  })

  test('refuses headers that control framing, routing, identity or the MCP transport', () => {
    for (const bad of ['Authorization', 'Host', 'Content-Length', 'Cookie', 'Transfer-Encoding', 'X-Forwarded-For', 'Mcp-Session-Id', 'Proxy-Authorization', 'HOST']) {
      expect(validateAuthHeaderName(bad)).not.toBeNull()
    }
    for (const bad of ['', 'two words', 'X_Underscore', '1Leading', 'a'.repeat(65), 'bad:header', 'x\r\ninjected']) {
      expect(validateAuthHeaderName(bad)).not.toBeNull()
    }
  })
})

describe('new server auth shape', () => {
  test('none carries no secret or header', () => {
    expect(validateMcpAuthShape('none', undefined, undefined)).toEqual({ headerName: null })
    expect('error' in validateMcpAuthShape('none', 's', undefined)).toBe(true)
    expect('error' in validateMcpAuthShape('none', undefined, 'X-API-Key')).toBe(true)
  })

  test('bearer needs a secret and no header name', () => {
    expect(validateMcpAuthShape('bearer_token', 's', undefined)).toEqual({ headerName: null })
    expect('error' in validateMcpAuthShape('bearer_token', undefined, undefined)).toBe(true)
    expect('error' in validateMcpAuthShape('bearer_token', 's', 'X-API-Key')).toBe(true)
  })

  test('api_key needs a secret and defaults or validates the header name', () => {
    expect(validateMcpAuthShape('api_key', 's', undefined)).toEqual({ headerName: 'X-API-Key' })
    expect(validateMcpAuthShape('api_key', 's', 'X-Token')).toEqual({ headerName: 'X-Token' })
    expect('error' in validateMcpAuthShape('api_key', undefined, 'X-Token')).toBe(true)
    expect('error' in validateMcpAuthShape('api_key', 's', 'Authorization')).toBe(true)
  })

  test('schemas reject unknown fields and bad keys', () => {
    const base = { name: 'Docs', key: 'docs-server', serverUrl: 'https://mcp.example.com/mcp' }
    expect(CreateMcpServerSchema.safeParse(base).success).toBe(true)
    expect(CreateMcpServerSchema.safeParse({ ...base, orgId: 'other-org' }).success).toBe(false)
    expect(CreateMcpServerSchema.safeParse({ ...base, key: 'Bad Key' }).success).toBe(false)
    expect(CreateMcpServerSchema.safeParse({ ...base, authType: 'basic_auth' }).success).toBe(false)
    expect(UpdateMcpServerSchema.safeParse({ status: 'published' }).success).toBe(false)
    expect(UpdateMcpServerSchema.safeParse({ encrypted_auth: 'x' }).success).toBe(false)
  })
})

describe('update plan protects the stored credential', () => {
  const bearer: McpServerCurrent = { server_url: 'https://a.example.com/mcp', auth_type: 'bearer_token', auth_header_name: null }
  const apiKey: McpServerCurrent = { server_url: 'https://a.example.com/mcp', auth_type: 'api_key', auth_header_name: 'X-Token' }
  const none: McpServerCurrent = { server_url: 'https://a.example.com/mcp', auth_type: 'none', auth_header_name: null }

  test('plain edits keep the credential untouched', () => {
    const plan = planMcpServerUpdate(bearer, { name: 'Renamed', description: 'd', status: 'disabled' })
    expect(plan).toEqual({ fields: { name: 'Renamed', description: 'd', status: 'disabled' }, clearSecret: false })
    expect('newSecret' in plan && plan.newSecret).toBeFalsy()
  })

  test('moving to a different host requires the secret again', () => {
    const blocked = planMcpServerUpdate(bearer, { serverUrl: 'https://evil.example.net/mcp' })
    expect('error' in blocked && blocked.error).toContain('different host')
    const allowed = planMcpServerUpdate(bearer, { serverUrl: 'https://evil.example.net/mcp', secret: 'new' })
    expect('fields' in allowed && allowed.newSecret).toBe('new')
  })

  test('a different path or the same origin does not need the secret', () => {
    const plan = planMcpServerUpdate(bearer, { serverUrl: 'https://a.example.com/v2/mcp' })
    expect('fields' in plan && plan.fields.server_url).toBe('https://a.example.com/v2/mcp')
    // A port change is a different origin.
    expect('error' in planMcpServerUpdate(bearer, { serverUrl: 'https://a.example.com:8443/mcp' })).toBe(true)
  })

  test('servers without auth can move freely, and unsafe URLs are refused', () => {
    expect('fields' in planMcpServerUpdate(none, { serverUrl: 'https://other.example.org/mcp' })).toBe(true)
    expect('error' in planMcpServerUpdate(none, { serverUrl: 'https://127.0.0.1/mcp' })).toBe(true)
    expect('error' in planMcpServerUpdate(bearer, { serverUrl: 'http://a.example.com/mcp', secret: 's' })).toBe(true)
  })

  test('changing the auth type needs a secret, and switching to none clears it', () => {
    expect('error' in planMcpServerUpdate(none, { authType: 'bearer_token' })).toBe(true)
    expect('error' in planMcpServerUpdate(bearer, { authType: 'api_key' })).toBe(true)
    const toApiKey = planMcpServerUpdate(bearer, { authType: 'api_key', secret: 's' })
    expect('fields' in toApiKey && toApiKey.fields).toEqual({ auth_type: 'api_key', auth_header_name: 'X-API-Key' })
    const toNone = planMcpServerUpdate(apiKey, { authType: 'none' })
    expect(toNone).toEqual({ fields: { auth_type: 'none', auth_header_name: null }, clearSecret: true })
    const toBearer = planMcpServerUpdate(apiKey, { authType: 'bearer_token', secret: 's' })
    expect('fields' in toBearer && toBearer.fields).toEqual({ auth_type: 'bearer_token', auth_header_name: null })
  })

  test('rotating a secret and renaming the header are allowed in place', () => {
    const rotate = planMcpServerUpdate(bearer, { secret: 'rotated' })
    expect('fields' in rotate && rotate.newSecret).toBe('rotated')
    const header = planMcpServerUpdate(apiKey, { authHeaderName: 'X-Other' })
    expect('fields' in header && header.fields).toEqual({ auth_header_name: 'X-Other' })
    expect('error' in planMcpServerUpdate(apiKey, { authHeaderName: 'Authorization' })).toBe(true)
  })

  test('secrets and header names that do not fit the auth type are refused', () => {
    expect('error' in planMcpServerUpdate(none, { secret: 's' })).toBe(true)
    expect('error' in planMcpServerUpdate(none, { authHeaderName: 'X-Token' })).toBe(true)
    expect('error' in planMcpServerUpdate(bearer, { authHeaderName: 'X-Token' })).toBe(true)
  })
})

describe('the stored credential never leaves the server', () => {
  test('public columns and the public mapper exclude encrypted_auth', () => {
    expect(MCP_SERVER_PUBLIC_COLUMNS).not.toContain('encrypted_auth')
    const row = { id: 'mcp-1', name: 'n', auth_type: 'bearer_token', encrypted_auth: 'iv:tag:cipher' }
    const out = toPublicMcpServer(row)
    expect(JSON.stringify(out)).not.toContain('cipher')
    expect(out.hasCredential).toBe(true)
    expect(toPublicMcpServer({ id: 'x', auth_type: 'none', encrypted_auth: null }).hasCredential).toBe(false)
  })

  test('route sources select only public columns and gate writes to owners and admins', () => {
    const list = read('src/app/api/v1/mcp-servers/route.ts')
    const item = read('src/app/api/v1/mcp-servers/[id]/route.ts')
    for (const source of [list, item]) {
      expect(source).not.toMatch(/select\([^)]*encrypted_auth/)
      expect(source).toContain('toPublicMcpServer(')
    }
    expect(list.match(/requireOrgRole\(ctx, \['owner', 'admin'\]\)/g)?.length).toBe(1)
    expect(item.match(/requireOrgRole\(ctx, \['owner', 'admin'\]\)/g)?.length).toBe(2)
    expect(list).toContain('assertSafeOutboundUrlResolved(')
    expect(item).toContain('assertSafeOutboundUrlResolved(')
    expect(list).toContain('encryptCredential({ secret })')
    expect(list).not.toContain('export const { GET, POST, PATCH')
  })

  test('the registry is not reachable with any service API token scope', () => {
    expect(requiredApiTokenScope('/api/v1/mcp-servers', 'GET')).toBeNull()
    expect(requiredApiTokenScope('/api/v1/mcp-servers', 'POST')).toBeNull()
    expect(requiredApiTokenScope('/api/v1/mcp-servers/mcp-1', 'PATCH')).toBeNull()
  })
})

// A token holding every scope that could plausibly matter must still be refused,
// because the registry holds credentials and is configured by people, not tokens.
type Row = Record<string, any>
function fakeFrom(tables: Record<string, Row[]>) {
  return (table: string) => {
    let rows = [...(tables[table] || [])]
    const b: any = {
      select() { return b }, is() { return b }, order() { return b }, limit() { return b }, update() { return b },
      eq(field: string, value: unknown) { rows = rows.filter(row => row[field] === value); return b },
      maybeSingle() { return Promise.resolve({ data: rows[0] ?? null, error: null }) },
      single() { return Promise.resolve({ data: rows[0] ?? null, error: null }) },
      then(resolve: (v: unknown) => unknown) { return Promise.resolve({ data: rows, error: null }).then(resolve) },
      insert() { return b },
    }
    return b
  }
}

describe('registry routes refuse service API tokens (real handlers)', () => {
  test('GET, POST, PATCH and DELETE return 403 for a fully scoped token', async () => {
    const token = `lf_live_${'registry'.padEnd(44, 'x')}`
    const tables: Record<string, Row[]> = {
      api_tokens: [{ id: 'tok-1', org_id: 'org-a', user_id: 'u1', scopes: ['mcp:access', 'mcp:execute', 'workflows:write', 'credentials:write', 'integrations:write', 'webhooks:write'], token_hash: createHash('sha256').update(token).digest('hex'), expires_at: null, revoked_at: null }],
      organization_members: [{ org_id: 'org-a', user_id: 'u1', status: 'active', role: 'owner', email: 'a@example.com' }],
      mcp_servers: [{ id: 'mcp-1', org_id: 'org-a', name: 'n', server_url: 'https://a.example.com', auth_type: 'none', auth_header_name: null }],
    }
    const original = (supabaseAdmin as any).from
    ;(supabaseAdmin as any).from = fakeFrom(tables)
    try {
      const list = await import('@/app/api/v1/mcp-servers/route')
      const item = await import('@/app/api/v1/mcp-servers/[id]/route')
      const make = (method: string, path: string, body?: unknown) => new NextRequest(`https://app.test${path}`, {
        method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}),
      })
      const ctx = { params: Promise.resolve({ id: 'mcp-1' }) } as any
      const results = await Promise.all([
        (list.GET as any)(make('GET', '/api/v1/mcp-servers'), ctx),
        (list.POST as any)(make('POST', '/api/v1/mcp-servers', { name: 'x', key: 'xx', serverUrl: 'https://b.example.com' }), ctx),
        (item.GET as any)(make('GET', '/api/v1/mcp-servers/mcp-1'), ctx),
        (item.PATCH as any)(make('PATCH', '/api/v1/mcp-servers/mcp-1', { status: 'disabled' }), ctx),
        (item.DELETE as any)(make('DELETE', '/api/v1/mcp-servers/mcp-1'), ctx),
      ])
      expect(results.map((res: Response) => res.status)).toEqual([403, 403, 403, 403, 403])
    } finally {
      ;(supabaseAdmin as any).from = original
    }
  })
})
