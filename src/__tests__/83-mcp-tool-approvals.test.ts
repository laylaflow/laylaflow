import { describe, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { NextRequest } from 'next/server'
import { requiredApiTokenScope } from '@/lib/api-token-scopes'
import { supabaseAdmin } from '@/lib/db'
import { DecideMcpToolCallRequestSchema } from '@/lib/validations'
import { canonicalJson, canRunApprovedRequest, hashMcpArguments, type McpToolGrantRow } from '@/services/mcp-server-registry'

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8')
const URL_A = 'https://mcp.example.com/mcp'
const grant = (over: Partial<McpToolGrantRow> = {}): McpToolGrantRow => ({ enabled: true, read_only: false, server_url: URL_A, ...over })

describe('MCP tool call approvals', () => {
  test('argument hashing ignores key order and distinguishes values', () => {
    expect(canonicalJson({ b: 1, a: { d: [2, 1], c: null } })).toBe('{"a":{"c":null,"d":[2,1]},"b":1}')
    expect(hashMcpArguments({ a: 1, b: 2 })).toBe(hashMcpArguments({ b: 2, a: 1 }))
    expect(hashMcpArguments({ a: 1 })).not.toBe(hashMcpArguments({ a: '1' }))
    expect(hashMcpArguments({})).toMatch(/^[a-f0-9]{64}$/)
    expect(hashMcpArguments({ a: 1 })).toBe(createHash('sha256').update('{"a":1}').digest('hex'))
  })

  test('an approved request runs only if the server and grant are unchanged', () => {
    expect(canRunApprovedRequest('active', URL_A, URL_A, grant())).toBeNull()
    expect(canRunApprovedRequest('disabled', URL_A, URL_A, grant())).toContain('disabled')
    expect(canRunApprovedRequest('active', 'https://other.example.com/', URL_A, grant())).toContain('address changed')
    expect(canRunApprovedRequest('active', URL_A, URL_A, null)).toContain('no longer enabled')
    expect(canRunApprovedRequest('active', URL_A, URL_A, grant({ enabled: false }))).toContain('no longer enabled')
    expect(canRunApprovedRequest('active', URL_A, URL_A, grant({ server_url: 'https://other.example.com/' }))).toContain('no longer enabled')
  })

  test('decision schema is strict', () => {
    expect(DecideMcpToolCallRequestSchema.safeParse({ decision: 'approve' }).success).toBe(true)
    expect(DecideMcpToolCallRequestSchema.safeParse({ decision: 'reject', note: 'no' }).success).toBe(true)
    expect(DecideMcpToolCallRequestSchema.safeParse({ decision: 'maybe' }).success).toBe(false)
    expect(DecideMcpToolCallRequestSchema.safeParse({ decision: 'approve', arguments: {} }).success).toBe(false)
    expect(DecideMcpToolCallRequestSchema.safeParse({ decision: 'approve', note: 'x'.repeat(501) }).success).toBe(false)
  })

  test('approve route validates first, claims atomically once, then calls with the stored arguments', () => {
    const route = read('src/app/api/v1/mcp-servers/[id]/requests/[requestId]/route.ts')
    expect(route).toContain("requireOrgRole(ctx, ['owner', 'admin'])")
    const order = ['hashMcpArguments(', 'canRunApprovedRequest(', 'decryptCredentialAsync(', "status: 'running'", 'callRemoteTool(']
    const positions = order.map((needle) => route.indexOf(needle, route.indexOf("// Approve.")))
    expect(positions.every((p) => p > 0)).toBe(true)
    expect([...positions].sort((a, b) => a - b)).toEqual(positions)
    // the claim is a conditional update on pending and unexpired, scoped to the org
    const claim = route.slice(route.indexOf("update({ status: 'running'"), route.indexOf('let outcome'))
    expect(claim).toContain(".eq('status', 'pending')")
    expect(claim).toContain(".gt('expires_at'")
    expect(claim).toContain(".eq('org_id', ctx.orgId)")
    // arguments come from the stored row, never from the approval request body
    expect(route).toContain('request.arguments as Record<string, unknown>')
    expect(route).not.toContain('parsed.data.arguments')
    // results are not persisted
    expect(route).not.toMatch(/outcome_summary:\s*outcome\.result/)
    expect(route.match(/callRemoteTool\(/g)?.length).toBe(1)
  })

  test('call route queues non read-only tools instead of calling them, and list route is admin-only', () => {
    const call = read('src/app/api/v1/mcp-servers/[id]/call/route.ts')
    const queue = call.slice(call.indexOf("decision.allow === 'approval'"), call.indexOf('let secret'))
    expect(queue).toContain('TABLES.mcp_tool_call_requests')
    expect(queue).not.toContain('callRemoteTool')
    expect(queue).not.toContain('decryptCredentialAsync')
    const list = read('src/app/api/v1/mcp-servers/[id]/requests/route.ts')
    expect(list).toContain("requireOrgRole(ctx, ['owner', 'admin'])")
    expect(list).toContain(".eq('org_id', ctx.orgId)")
  })

  test('migration freezes request content and limits status transitions', () => {
    const sql = read('supabase/migrations/0066_mcp_tool_call_requests.sql')
    expect(sql).toContain("OLD.status = 'pending' AND NEW.status IN ('running', 'rejected', 'expired')")
    expect(sql).toContain("OLD.status = 'running' AND NEW.status IN ('succeeded', 'failed')")
    expect(sql).toContain('request content is immutable')
    expect(sql).toContain("WHERE status = 'pending'")
  })
})

type Row = Record<string, any>
describe('approval routes refuse service API tokens (real handlers)', () => {
  test('call, list and decide return 403 for a fully scoped token', async () => {
    const token = `fp_live_${'approvals'.padEnd(44, 'x')}`
    const tables: Record<string, Row[]> = {
      api_tokens: [{ id: 'tok-1', org_id: 'org-a', user_id: 'u1', scopes: ['mcp:access', 'mcp:execute', 'workflows:write', 'credentials:write', 'integrations:write', 'webhooks:write'], token_hash: createHash('sha256').update(token).digest('hex'), expires_at: null, revoked_at: null }],
      organization_members: [{ org_id: 'org-a', user_id: 'u1', status: 'active', role: 'owner', email: 'a@example.com' }],
    }
    const fakeFrom = (table: string) => {
      let rows = [...(tables[table] || [])]
      const b: any = {
        select() { return b }, is() { return b }, order() { return b }, limit() { return b }, update() { return b }, insert() { return b },
        eq(field: string, value: unknown) { rows = rows.filter((row) => row[field] === value); return b },
        maybeSingle() { return Promise.resolve({ data: rows[0] ?? null, error: null }) },
        single() { return Promise.resolve({ data: rows[0] ?? null, error: null }) },
        then(resolve: (v: unknown) => unknown) { return Promise.resolve({ data: rows, error: null }).then(resolve) },
      }
      return b
    }
    const original = (supabaseAdmin as any).from
    ;(supabaseAdmin as any).from = fakeFrom
    try {
      const call = await import('@/app/api/v1/mcp-servers/[id]/call/route')
      const list = await import('@/app/api/v1/mcp-servers/[id]/requests/route')
      const decide = await import('@/app/api/v1/mcp-servers/[id]/requests/[requestId]/route')
      const make = (method: string, path: string, body?: unknown) => new NextRequest(`https://app.test${path}`, {
        method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}),
      })
      const ctx = { params: Promise.resolve({ id: 'mcp-1', requestId: 'mcr-1' }) } as any
      const results = await Promise.all([
        (call.POST as any)(make('POST', '/api/v1/mcp-servers/mcp-1/call', { toolName: 'x' }), ctx),
        (list.GET as any)(make('GET', '/api/v1/mcp-servers/mcp-1/requests'), ctx),
        (decide.POST as any)(make('POST', '/api/v1/mcp-servers/mcp-1/requests/mcr-1', { decision: 'approve' }), ctx),
      ])
      expect(results.map((res: Response) => res.status)).toEqual([403, 403, 403])
      for (const path of ['/api/v1/mcp-servers/mcp-1/requests', '/api/v1/mcp-servers/mcp-1/requests/mcr-1']) {
        for (const verb of ['GET', 'POST']) expect(requiredApiTokenScope(path, verb)).toBeNull()
      }
    } finally {
      ;(supabaseAdmin as any).from = original
    }
  })
})
