import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { NextRequest } from 'next/server'
import { supabaseAdmin } from '@/lib/db'
import { AgentToolPolicyInputSchema, DEFAULT_AGENT_TOOL_POLICY, TOOL_CALL_LIMIT_MESSAGE, integrationAllowed, limitToolCalls, loadAgentToolPolicy } from '@/services/agent-tool-policy'
import { assertIntegrationsAllowed, AgentToolBrokerError } from '@/services/agent-tool-broker'
import type { ToolDef } from '@/services/ai-orchestrator'
import { createFakeDb, startSessionAuth, type Tables } from './session-route-fixture'

const tool = (name: string, run: () => Promise<unknown> = async () => name): ToolDef => ({ name, description: '', parameters: {}, execute: run })

describe('limitToolCalls', () => {
  test('no limit returns the same tools', () => {
    const tools = [tool('a')]
    const out = limitToolCalls(tools, null)
    expect(out.tools).toBe(tools)
    expect(out.wrapped.get(tools[0])).toBe(tools[0])
  })
  test('the allowance is shared by every wrapped tool', async () => {
    const a = tool('a'); const b = tool('b')
    const { tools } = limitToolCalls([a, b], 3)
    await tools[0].execute({}); await tools[1].execute({}); await tools[0].execute({})
    await expect(tools[1].execute({})).rejects.toThrow(TOOL_CALL_LIMIT_MESSAGE)
    await expect(tools[0].execute({})).rejects.toThrow(TOOL_CALL_LIMIT_MESSAGE)
  })
  test('a failing tool still uses a slot, and the originals are not changed', async () => {
    let calls = 0
    const bad = tool('bad', async () => { calls += 1; throw new Error('boom') })
    const { tools } = limitToolCalls([bad], 2)
    await expect(tools[0].execute({})).rejects.toThrow('boom')
    await expect(tools[0].execute({})).rejects.toThrow('boom')
    await expect(tools[0].execute({})).rejects.toThrow(TOOL_CALL_LIMIT_MESSAGE)
    expect(calls).toBe(2)
    await expect(bad.execute({})).rejects.toThrow('boom')
  })
  test('concurrent calls cannot overshoot', async () => {
    let ran = 0
    const slow = tool('slow', async () => { await new Promise(r => setTimeout(r, 5)); ran += 1 })
    const { tools } = limitToolCalls([slow], 3)
    const results = await Promise.allSettled(Array.from({ length: 10 }, () => tools[0].execute({})))
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(3)
    expect(ran).toBe(3)
  })
  test('the wrapper keeps name, description and parameters', () => {
    const original: ToolDef = { name: 'n', description: 'd', parameters: { type: 'object' }, execute: async () => 1 }
    const w = limitToolCalls([original], 1).tools[0]
    expect([w.name, w.description, w.parameters]).toEqual(['n', 'd', { type: 'object' }])
  })
})

describe('integration allow-list', () => {
  test('null allows anything; a list allows only its members; empty allows nothing', () => {
    expect(integrationAllowed({ ...DEFAULT_AGENT_TOOL_POLICY }, 'github')).toBe(true)
    expect(integrationAllowed({ ...DEFAULT_AGENT_TOOL_POLICY, allowedIntegrations: ['github'] }, 'github')).toBe(true)
    expect(integrationAllowed({ ...DEFAULT_AGENT_TOOL_POLICY, allowedIntegrations: ['github'] }, 'stripe')).toBe(false)
    expect(integrationAllowed({ ...DEFAULT_AGENT_TOOL_POLICY, allowedIntegrations: [] }, 'github')).toBe(false)
  })
  test('the broker guard refuses a disallowed credential instead of dropping it', () => {
    const creds = [{ integration_id: 'github' }, { integration_id: 'stripe' }]
    expect(() => assertIntegrationsAllowed(creds, ['github'])).toThrow(AgentToolBrokerError)
    expect(() => assertIntegrationsAllowed(creds, ['github', 'stripe'])).not.toThrow()
    expect(() => assertIntegrationsAllowed(creds, null)).not.toThrow()
    expect(() => assertIntegrationsAllowed(creds, undefined)).not.toThrow()
    expect(() => assertIntegrationsAllowed(creds, [])).toThrow()
  })
})

describe('policy input schema', () => {
  const ok = { allowedIntegrations: ['github'], mcpEnabled: true, proposalsEnabled: false, maxToolCalls: 5, maxIterations: 4, allowedResources: null }
  test('accepts a valid policy and null limits', () => {
    expect(AgentToolPolicyInputSchema.safeParse(ok).success).toBe(true)
    expect(AgentToolPolicyInputSchema.safeParse({ ...ok, allowedIntegrations: null, maxToolCalls: null, maxIterations: null }).success).toBe(true)
  })
  test('rejects bad values and unknown fields', () => {
    for (const bad of [{ ...ok, orgId: 'x' }, { ...ok, maxToolCalls: 0 }, { ...ok, maxToolCalls: 101 }, { ...ok, maxIterations: 21 }, { ...ok, maxIterations: 1.5 }, { ...ok, allowedIntegrations: ['GitHub'] }, { ...ok, allowedIntegrations: ['a b'] }, { ...ok, allowedIntegrations: Array(51).fill('x') }, { ...ok, mcpEnabled: 'yes' }]) {
      expect(AgentToolPolicyInputSchema.safeParse(bad).success).toBe(false)
    }
  })
})

const tables: Tables = {}
let fail = false
const fake = createFakeDb(tables, { failure: (table) => (fail && table === 'ai_agent_settings' ? { message: 'database unavailable' } : null) })
let auth: Awaited<ReturnType<typeof startSessionAuth>>
const original = { from: (supabaseAdmin as any).from }
type H = (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>
let ROUTE: { GET: H; PUT: H }
let _SETTINGS: { GET: H; PUT: H }

beforeAll(async () => {
  auth = await startSessionAuth()
  ;(supabaseAdmin as any).from = fake.from
  ROUTE = (await import('@/app/api/v1/ai/agent-tool-policy/route')) as unknown as typeof ROUTE
  _SETTINGS = (await import('@/app/api/v1/ai/agent-settings/route')) as unknown as typeof _SETTINGS
})
afterAll(() => { auth.stop(); (supabaseAdmin as any).from = original.from })

let counter = 0
beforeEach(() => {
  for (const key of Object.keys(tables)) delete tables[key]
  Object.assign(tables, { profiles: [], organization_members: [], audit_logs: [], api_tokens: [], ai_agent_settings: [] })
  fail = false
})
async function signIn(role: 'owner' | 'admin' | 'member', orgId = 'org-a') {
  const userId = `user-${++counter}`
  tables.profiles.push({ id: userId, org_id: orgId, email: `${userId}@example.com` })
  tables.organization_members.push({ org_id: orgId, user_id: userId, status: 'active', role, email: `${userId}@example.com` })
  return { userId, token: await auth.mint(userId) }
}
const call = (handler: H, method: string, token: string | null, body?: unknown, path = 'agent-tool-policy') => handler(new NextRequest(`https://app.test/api/v1/ai/${path}`, {
  method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
}), { params: Promise.resolve({}) })
const POLICY = { allowedIntegrations: ['github'], mcpEnabled: false, proposalsEnabled: false, maxToolCalls: 5, maxIterations: 4, allowedResources: null }

describe('/api/v1/ai/agent-tool-policy', () => {
  test('requires sign-in; with no row the policy is the unrestricted default', async () => {
    expect((await call(ROUTE.GET, 'GET', null)).status).toBe(401)
    const { token } = await signIn('member')
    expect((await (await call(ROUTE.GET, 'GET', token)).json()).data.policy).toEqual(DEFAULT_AGENT_TOOL_POLICY)
  })
  test('only owners and admins can change it; members can read it', async () => {
    const member = await signIn('member'); const admin = await signIn('admin')
    expect((await call(ROUTE.PUT, 'PUT', member.token, POLICY)).status).toBe(403)
    expect(tables.ai_agent_settings).toHaveLength(0)
    expect((await call(ROUTE.PUT, 'PUT', admin.token, POLICY)).status).toBe(200)
    expect(tables.ai_agent_settings[0]).toMatchObject({ org_id: 'org-a', tool_allowed_integrations: ['github'], tool_mcp_enabled: false, tool_proposals_enabled: false, tool_max_calls: 5, tool_max_iterations: 4, updated_by: admin.userId })
    expect((await (await call(ROUTE.GET, 'GET', member.token)).json()).data.policy).toEqual(POLICY)
  })
  test('duplicates are removed and the policy is per organization', async () => {
    const other = await signIn('owner', 'org-b'); const mine = await signIn('member')
    await call(ROUTE.PUT, 'PUT', other.token, { ...POLICY, allowedIntegrations: ['github', 'github'] })
    expect(tables.ai_agent_settings[0].tool_allowed_integrations).toEqual(['github'])
    expect((await (await call(ROUTE.GET, 'GET', mine.token)).json()).data.policy).toEqual(DEFAULT_AGENT_TOOL_POLICY)
  })
  test('invalid bodies are 400 and database failures do not leak', async () => {
    const admin = await signIn('admin')
    expect((await call(ROUTE.PUT, 'PUT', admin.token, { ...POLICY, maxToolCalls: 0 })).status).toBe(400)
    expect((await call(ROUTE.PUT, 'PUT', admin.token, { ...POLICY, orgId: 'org-b' })).status).toBe(400)
    fail = true
    const res = await call(ROUTE.GET, 'GET', admin.token)
    expect(res.status).toBe(503)
    expect(JSON.stringify(await res.json())).not.toContain('database unavailable')
  })
  test('a stored value that is not an array never means "any integration"', async () => {
    tables.ai_agent_settings.push({ org_id: 'org-a', tool_allowed_integrations: 'github', tool_mcp_enabled: null, tool_proposals_enabled: 'x', tool_max_calls: 'many', tool_max_iterations: 0 })
    const policy = await loadAgentToolPolicy('org-a')
    expect(policy.allowedIntegrations).toEqual([])
    expect(policy.maxToolCalls).toBeNull()
    expect(policy.maxIterations).toBeNull()
  })
  test('saving the memory/delegation switches does not touch the tool policy', () => {
    const src = readFileSync(join(process.cwd(), 'src/services/agent-settings.ts'), 'utf8')
    expect(src).not.toContain('tool_')
  })
  test('the migration keeps defaults unrestricted and is service-role only', () => {
    const sql = readFileSync(join(process.cwd(), 'supabase/migrations/0082_agent_tool_policy.sql'), 'utf8')
    expect(sql).toContain('tool_mcp_enabled boolean NOT NULL DEFAULT true')
    expect(sql).toContain('tool_proposals_enabled boolean NOT NULL DEFAULT true')
    expect(sql).not.toMatch(/GRANT .* TO (anon|authenticated)/i)
  })
})
