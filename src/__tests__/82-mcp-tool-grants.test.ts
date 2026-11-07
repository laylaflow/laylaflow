import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { requiredApiTokenScope } from '@/lib/api-token-scopes'
import { CallMcpToolSchema, SetMcpToolGrantSchema } from '@/lib/validations'
import { decideRemoteToolCall, MCP_CALL_ARGS_MAX_BYTES, type McpToolGrantRow } from '@/services/mcp-server-registry'

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8')
const URL_A = 'https://mcp.example.com/mcp'
const grant = (over: Partial<McpToolGrantRow> = {}): McpToolGrantRow => ({ enabled: true, read_only: true, server_url: URL_A, ...over })

describe('MCP remote tool grants', () => {
  test('default deny: no grant, disabled grant, or grant for another URL is refused', () => {
    expect(decideRemoteToolCall('active', URL_A, null)).toMatchObject({ allow: false, status: 403 })
    expect(decideRemoteToolCall('active', URL_A, grant({ enabled: false }))).toMatchObject({ allow: false, status: 403 })
    expect(decideRemoteToolCall('active', URL_A, grant({ server_url: 'https://evil.example.com/mcp' }))).toMatchObject({ allow: false, status: 403 })
  })

  test('read-only tools run, other enabled tools need approval, disabled servers are refused', () => {
    expect(decideRemoteToolCall('active', URL_A, grant())).toEqual({ allow: true })
    expect(decideRemoteToolCall('active', URL_A, grant({ read_only: false }))).toEqual({ allow: 'approval' })
    expect(decideRemoteToolCall('disabled', URL_A, grant())).toMatchObject({ allow: false, status: 409 })
  })

  test('input schemas are strict and bounded', () => {
    expect(SetMcpToolGrantSchema.safeParse({ toolName: 'search', enabled: true }).data).toEqual({ toolName: 'search', enabled: true, readOnly: false, agentMayPropose: false })
    expect(SetMcpToolGrantSchema.safeParse({ toolName: 'bad name', enabled: true }).success).toBe(false)
    expect(SetMcpToolGrantSchema.safeParse({ toolName: 'a', enabled: true, extra: 1 }).success).toBe(false)
    expect(SetMcpToolGrantSchema.safeParse({ toolName: 'a' }).success).toBe(false)
    // Agent proposals are opt-in and only make sense for data-changing tools.
    expect(SetMcpToolGrantSchema.safeParse({ toolName: 'a', enabled: true, agentMayPropose: true }).data?.agentMayPropose).toBe(true)
    expect(SetMcpToolGrantSchema.safeParse({ toolName: 'a', enabled: true, readOnly: true, agentMayPropose: true }).success).toBe(false)
    expect(CallMcpToolSchema.safeParse({ toolName: 'a' }).data).toEqual({ toolName: 'a', arguments: {} })
    expect(CallMcpToolSchema.safeParse({ toolName: 'a', arguments: [] }).success).toBe(false)
    expect(CallMcpToolSchema.safeParse({ toolName: '../a' }).success).toBe(false)
    expect(MCP_CALL_ARGS_MAX_BYTES).toBe(102400)
  })

  test('call route enforces role, rate limit, org scoping and the decision before any network call', () => {
    const route = read('src/app/api/v1/mcp-servers/[id]/call/route.ts')
    expect(route).toContain("requireOrgRole(ctx, ['owner', 'admin'])")
    expect(route).toContain('checkRateLimit(')
    expect(route.match(/\.eq\('org_id', ctx\.orgId\)/g)?.length).toBe(3)
    const decide = route.indexOf('decideRemoteToolCall(')
    expect(decide).toBeGreaterThan(0)
    expect(decide).toBeLessThan(route.indexOf('decryptCredentialAsync('))
    expect(decide).toBeLessThan(route.indexOf('callRemoteTool('))
  })

  test('grant route is admin-gated for writes and stores the server URL with the grant', () => {
    const route = read('src/app/api/v1/mcp-servers/[id]/tool-grants/route.ts')
    expect(route.match(/requireOrgRole\(ctx, \['owner', 'admin'\]\)/g)?.length).toBe(1)
    expect(route).toContain('server_url: String(server.server_url)')
    expect(route).toContain('MCP_TOOL_GRANT_LIMIT_PER_SERVER')
  })

  test('the grant route always writes the agent switch and only for enabled data-changing tools', () => {
    const route = read('src/app/api/v1/mcp-servers/[id]/tool-grants/route.ts')
    expect(route).toContain('agent_may_propose: parsed.data.enabled && !parsed.data.readOnly && parsed.data.agentMayPropose')
    expect(route).toContain('agent_may_propose,created_at')
  })

  test('changing a server URL removes its grants, and nothing here is reachable with API tokens', () => {
    const item = read('src/app/api/v1/mcp-servers/[id]/route.ts')
    expect(item).toContain('update.server_url !== undefined')
    expect(item).toContain('TABLES.mcp_server_tool_grants')
    for (const path of ['/api/v1/mcp-servers/mcp-1/call', '/api/v1/mcp-servers/mcp-1/tool-grants']) {
      for (const verb of ['GET', 'POST', 'PUT']) expect(requiredApiTokenScope(path, verb)).toBeNull()
    }
  })

  test('migration keeps default deny and the unique grant per tool', () => {
    const sql = read('supabase/migrations/0060_mcp_server_tool_grants.sql')
    expect(sql).toContain('enabled boolean NOT NULL DEFAULT false')
    expect(sql).toContain('read_only boolean NOT NULL DEFAULT false')
    expect(sql).toContain('UNIQUE (server_id, tool_name)')
    expect(sql).toContain('ENABLE ROW LEVEL SECURITY')
  })
})
