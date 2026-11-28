import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { NextRequest } from 'next/server'
import { exportJWK, generateKeyPair, SignJWT } from 'jose'
import { supabaseAdmin } from '@/lib/db'
import { hashMcpArguments, type McpToolGrantRow } from '@/services/mcp-server-registry'
import { AgentMcpToolsError, createAgentMcpToolBuilder } from '@/services/agent-mcp-tools'
import { AgentResourceDeniedError, AllowedResourcesSchema, SCOPABLE_INTEGRATIONS, assertResourceAllowed } from '@/services/agent-resource-scope'
import type { McpServerRow } from '@/services/mcp-workflow-node'

// Resource limits for MCP tools (Phase 3.3): an organization can limit agents to specific MCP SERVERS.

type Row = Record<string, any>

// ── A tiny in-memory stand-in for supabaseAdmin.from(): filters, update, insert, counts ──
function makeDb(tables: Record<string, Row[]>, opts: { claimError?: string } = {}) {
  const from = (table: string) => {
    const filters: Array<(row: Row) => boolean> = []
    let patch: Row | null = null
    let insertRow: Row | null = null
    let countMode = false
    let head = false
    let limitN = Infinity
    const rows = () => (tables[table] ??= [])
    const matched = () => rows().filter((row) => filters.every((f) => f(row)))
    const run = () => {
      if (insertRow) { rows().push(insertRow); return { data: [insertRow], error: null } }
      if (patch) {
        if (table === 'mcp_tool_call_requests' && patch.status === 'running' && opts.claimError) return { data: null, error: { message: opts.claimError } }
        const hit = matched(); for (const row of hit) Object.assign(row, patch); return { data: hit, error: null }
      }
      const hit = matched().slice(0, limitN)
      return { data: head ? null : hit, error: null, ...(countMode ? { count: matched().length } : {}) }
    }
    const b: any = {
      select(_cols?: string, o?: { count?: string; head?: boolean }) { if (o?.count) countMode = true; if (o?.head) head = true; return b },
      eq(f: string, v: unknown) { filters.push((r) => r[f] === v); return b },
      neq(f: string, v: unknown) { filters.push((r) => r[f] !== v); return b },
      in(f: string, vs: unknown[]) { filters.push((r) => vs.includes(r[f])); return b },
      gt(f: string, v: string) { filters.push((r) => String(r[f]) > v); return b },
      lt(f: string, v: string) { filters.push((r) => String(r[f]) < v); return b },
      is(f: string, v: unknown) { filters.push((r) => (v === null ? r[f] == null : r[f] === v)); return b },
      not(f: string, op: string, v: unknown) { if (op === 'is') filters.push((r) => (v === null ? r[f] != null : r[f] !== v)); return b },
      order() { return b }, limit(n: number) { limitN = n; return b },
      update(p: Row) { patch = p; return b }, insert(r: Row) { insertRow = { ...r }; return b },
      maybeSingle() { const r = run(); return Promise.resolve({ ...r, data: Array.isArray(r.data) ? (r.data[0] ?? null) : r.data }) },
      single() { return b.maybeSingle() },
      then(resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) { return Promise.resolve(run()).then(resolve, reject) },
    }
    return b
  }
  return from
}


let server: ReturnType<typeof Bun.serve>
let sign: (userId: string) => Promise<string>
const savedUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
const original = (supabaseAdmin as any).from
beforeAll(async () => {
  const { publicKey, privateKey } = await generateKeyPair('RS256')
  const jwk = { ...(await exportJWK(publicKey)), kid: 'test-key', alg: 'RS256', use: 'sig' }
  server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => Response.json({ keys: [jwk] }) })
  const base = `http://127.0.0.1:${server.port}`
  process.env.NEXT_PUBLIC_SUPABASE_URL = base
  sign = (userId) => new SignJWT({ email: `${userId}@example.com` }).setProtectedHeader({ alg: 'RS256', kid: 'test-key' })
    .setSubject(userId).setIssuer(`${base}/auth/v1`).setAudience('authenticated').setIssuedAt().setExpirationTime('10m').sign(privateKey)
})
afterAll(() => {
  ;(supabaseAdmin as any).from = original
  server?.stop(true)
  if (savedUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL; else process.env.NEXT_PUBLIC_SUPABASE_URL = savedUrl
})

const denied = (allowed: Record<string, string[]> | null, serverId: unknown) => {
  try { assertResourceAllowed(allowed, 'mcp', 'call', { server_id: serverId }); return false } catch (error) { if (error instanceof AgentResourceDeniedError) return true; throw error }
}

describe('MCP server limits: the rule', () => {
  test('MCP is one of the integrations an admin can limit, and the saved shape is accepted', () => {
    expect(SCOPABLE_INTEGRATIONS).toContain('mcp')
    expect(AllowedResourcesSchema.safeParse({ mcp: ['mcp-1', 'mcp-2'] }).success).toBe(true)
  })
  test('no entry means no limit; a listed server is allowed; any other is refused; an empty list refuses all', () => {
    expect(denied(null, 'mcp-9')).toBe(false)
    expect(denied({ github: ['a/b'] }, 'mcp-9')).toBe(false)
    expect(denied({ mcp: ['mcp-1'] }, 'mcp-1')).toBe(false)
    expect(denied({ mcp: ['mcp-1'] }, 'mcp-2')).toBe(true)
    expect(denied({ mcp: [] }, 'mcp-1')).toBe(true)
  })
  test('look-alike ids and non-strings are refused, not matched loosely', () => {
    for (const id of ['mcp-1 ', ' mcp-1', 'mcp-1/../mcp-2', 'MCP-1', 'mcp-1\n', '', undefined, null, 1, ['mcp-1'], { toString: () => 'mcp-1' }]) {
      expect(denied({ mcp: ['mcp-1'] }, id)).toBe(true)
    }
  })
})

const URL_A = 'https://mcp.example.com/mcp'
const mkServer = (id: string): McpServerRow => ({ id, org_id: 'org-a', name: id, key: id, server_url: URL_A, auth_type: 'bearer_token', auth_header_name: null, encrypted_auth: 'enc', status: 'active' })
const READ: McpToolGrantRow = { enabled: true, read_only: true, server_url: URL_A }
const remote = (name: string) => ({ name, title: '', description: '', readOnlyHint: true, inputSchema: { type: 'object', properties: {} } })

function build() {
  const seen = { loadServer: 0, listTools: 0, calls: 0, proposals: 0 }
  const builder = createAgentMcpToolBuilder({
    async loadServer(_org, id) { seen.loadServer += 1; return mkServer(id) },
    async loadGrant(_org, _id, tool) { return tool === 'delete_page' ? { ...READ, read_only: false, agent_may_propose: true } as McpToolGrantRow : READ },
    async listReadOnlyGrantNames() { return ['search'] },
    async listProposeGrantNames() { return ['delete_page'] },
    async createProposal() { seen.proposals += 1; return { requestId: 'r1', deduplicated: false } },
    async listTools() { seen.listTools += 1; return [remote('search'), remote('delete_page')] },
    async call() { seen.calls += 1; return { isError: false, text: 'ok', truncated: false } },
    async readSecret() { return 's' }, async allowRate() { return true },
    async auditStart() { return 'a' }, async auditFinish() {},
  })
  return { builder, seen }
}
const params = { orgId: 'org-a', userId: 'u1', runId: 'run-1' }
const refusal = async (promise: Promise<unknown>) => { try { await promise; return null } catch (error) { return error instanceof AgentMcpToolsError ? error : (() => { throw error })() } }

describe('MCP server limits: building the agent tools', () => {
  test('a server outside the limit is refused before any server is contacted', async () => {
    const { builder, seen } = build()
    const error = await refusal(builder({ ...params, serverIds: ['mcp-2'], allowedResources: { mcp: ['mcp-1'] } }))
    expect(error?.code).toBe('RESOURCE_DENIED')
    expect(error?.message).toContain('does not allow agents to use this resource')
    expect(seen).toEqual({ loadServer: 0, listTools: 0, calls: 0, proposals: 0 })
  })
  test('one disallowed server among allowed ones refuses the whole run, never silently dropping it', async () => {
    const { builder, seen } = build()
    const error = await refusal(builder({ ...params, serverIds: ['mcp-1', 'mcp-2'], allowedResources: { mcp: ['mcp-1'] } }))
    expect(error?.code).toBe('RESOURCE_DENIED')
    expect(seen.listTools).toBe(0)
  })
  test('an empty list allows no MCP server at all', async () => {
    const { builder } = build()
    expect((await refusal(builder({ ...params, serverIds: ['mcp-1'], allowedResources: { mcp: [] } })))?.code).toBe('RESOURCE_DENIED')
  })
  test('a listed server builds both the read tool and the propose-only tool, and they work', async () => {
    const { builder, seen } = build()
    const tools = await builder({ ...params, serverIds: ['mcp-1'], allowedResources: { mcp: ['mcp-1'] } })
    expect(tools).toHaveLength(2)
    await tools.find(t => !t.name.includes('propose'))!.execute({})
    await tools.find(t => t.name.includes('propose'))!.execute({})
    expect(seen.calls).toBe(1)
    expect(seen.proposals).toBe(1)
  })
  test('without a limit, or with limits only on other integrations, nothing changes', async () => {
    const { builder } = build()
    expect(await builder({ ...params, serverIds: ['mcp-1'] })).toHaveLength(2)
    expect(await builder({ ...params, serverIds: ['mcp-1'], allowedResources: { github: ['a/b'] } })).toHaveLength(2)
  })
})

describe('MCP server limits: the run route passes the policy through', () => {
  const route = readFileSync('src/app/api/v1/ai/agent/run/route.ts', 'utf8')
  const mcpBlock = route.slice(route.indexOf('buildMcpReadOnlyAgentTools({'))
  test('the limit reaches the builder and a refusal is a 403', () => {
    expect(mcpBlock.slice(0, 400)).toContain('allowedResources: toolPolicy.allowedResources')
    expect(mcpBlock).toContain("error.code === 'INVALID_SCOPE' || error.code === 'RESOURCE_DENIED'")
  })
})

const ARGS = { pageId: 'p-1' }
const world = (opts: { agentProposed: boolean; settings?: Row | null }) => {
  const tables: Record<string, Row[]> = {
    profiles: [{ id: 'u-a', org_id: 'org-a', email: 'u-a@example.com' }],
    organization_members: [{ id: 'm-u-a', org_id: 'org-a', user_id: 'u-a', role: 'owner', status: 'active', email: 'u-a@example.com' }],
    mcp_servers: [{ id: 'mcp-1', org_id: 'org-a', name: 'KB', status: 'active', server_url: 'https://127.0.0.1:1/mcp', auth_type: 'none', auth_header_name: null, encrypted_auth: null }],
    mcp_server_tool_grants: [{ server_id: 'mcp-1', org_id: 'org-a', tool_name: 'delete_page', enabled: true, read_only: false, server_url: 'https://127.0.0.1:1/mcp' }],
    ai_agent_settings: opts.settings ? [{ org_id: 'org-a', ...opts.settings }] : [],
    mcp_tool_call_requests: [{ id: 'mcr-1', org_id: 'org-a', server_id: 'mcp-1', tool_name: 'delete_page', arguments: ARGS, arguments_sha256: hashMcpArguments(ARGS),
      server_url: 'https://127.0.0.1:1/mcp', status: 'pending', requested_by: 'u-x', reviewed_by: null, self_approved: false,
      expires_at: new Date(Date.now() + 3600e3).toISOString(), created_at: new Date().toISOString(), proposed_by_agent_run_id: opts.agentProposed ? 'run-1' : null }],
    audit_logs: [], api_tokens: [],
  }
  ;(supabaseAdmin as any).from = makeDb(tables)
  return tables
}
const approve = async () => {
  const handler = (await import('@/app/api/v1/mcp-servers/[id]/requests/[requestId]/route')).POST as any
  const req = new NextRequest('https://app.test/api/v1/mcp-servers/mcp-1/requests/mcr-1', { method: 'POST', headers: { authorization: `Bearer ${await sign('u-a')}`, 'content-type': 'application/json' }, body: JSON.stringify({ decision: 'approve' }) })
  const res: Response = await handler(req, { params: Promise.resolve({ id: 'mcp-1', requestId: 'mcr-1' }) })
  return { status: res.status, json: await res.json() as any }
}

describe('MCP server limits: approving an agent-proposed call uses the CURRENT limit', () => {
  test('a limit set after the agent queued the call blocks it, and the request stays pending and unclaimed', async () => {
    const t = world({ agentProposed: true, settings: { tool_allowed_resources: { mcp: ['mcp-other'] } } })
    const res = await approve()
    expect(res.status).toBe(403)
    expect(res.json.error).toContain('The call was not made')
    expect(t.mcp_tool_call_requests[0]).toMatchObject({ status: 'pending', reviewed_by: null })
  })
  test('a server on the list proceeds past the limit (the call itself then runs and fails against the closed test port)', async () => {
    const t = world({ agentProposed: true, settings: { tool_allowed_resources: { mcp: ['mcp-1'] } } })
    const res = await approve()
    expect(res.status).toBe(200)
    expect(t.mcp_tool_call_requests[0].status).not.toBe('pending')
  })
  test('a request a person queued (not an agent) is not held to the agent limits', async () => {
    const t = world({ agentProposed: false, settings: { tool_allowed_resources: { mcp: [] } } })
    const res = await approve()
    expect(res.status).toBe(200)
    expect(t.mcp_tool_call_requests[0].status).not.toBe('pending')
  })
  test('with no policy row at all, agent calls are unlimited as before', async () => {
    const t = world({ agentProposed: true, settings: null })
    expect((await approve()).status).toBe(200)
    expect(t.mcp_tool_call_requests[0].status).not.toBe('pending')
  })
  test('a policy that cannot be understood stops the approval instead of guessing "no limit"', async () => {
    const t = world({ agentProposed: true, settings: { tool_allowed_resources: 'garbage' } })
    const res = await approve()
    expect(res.status).toBe(503)
    expect(t.mcp_tool_call_requests[0].status).toBe('pending')
  })
})
