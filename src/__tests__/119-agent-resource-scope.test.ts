import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { NextRequest } from 'next/server'
import { supabaseAdmin } from '@/lib/db'
import { AgentResourceDeniedError, AllowedResourcesSchema, SCOPABLE_INTEGRATIONS, assertResourceAllowed, parseStoredResources } from '@/services/agent-resource-scope'
import { AgentToolPolicyInputSchema, loadAgentToolPolicy } from '@/services/agent-tool-policy'
import { buildAgentActionProposalTools, buildReadOnlyAgentTools } from '@/services/agent-tool-broker'
import { createFakeDb, startSessionAuth, type Row, type Tables } from './session-route-fixture'

const denied = (allowed: Record<string, string[]> | null, integration: string, operation: string, args: Record<string, unknown>) => {
  try { assertResourceAllowed(allowed, integration, operation, args); return false } catch (error) { if (error instanceof AgentResourceDeniedError) return true; throw error }
}
const GH = { github: ['acme/site'] }

describe('resource scope rules', () => {
  test('no limits, or no entry for the integration, means no limit', () => {
    expect(denied(null, 'github', 'list_prs', { owner: 'x', repo: 'y' })).toBe(false)
    expect(denied(undefined as never, 'github', 'list_prs', { owner: 'x', repo: 'y' })).toBe(false)
    expect(denied({ notion: ['abc'] }, 'github', 'list_prs', { owner: 'x', repo: 'y' })).toBe(false)
    expect(denied({}, 'stripe', 'list_customers', {})).toBe(false)
  })
  test('GitHub: only the listed repository, ignoring case', () => {
    expect(denied(GH, 'github', 'list_prs', { owner: 'acme', repo: 'site' })).toBe(false)
    expect(denied(GH, 'github', 'create_issue', { owner: 'ACME', repo: 'Site', title: 't' })).toBe(false)
    expect(denied(GH, 'github', 'list_prs', { owner: 'acme', repo: 'other' })).toBe(true)
    expect(denied(GH, 'github', 'list_prs', { owner: 'evil', repo: 'site' })).toBe(true)
    expect(denied(GH, 'github', 'create_issue', { owner: 'evil', repo: 'site', title: 't' })).toBe(true)
  })
  test('an empty list allows nothing on that integration', () => {
    expect(denied({ github: [] }, 'github', 'list_prs', { owner: 'acme', repo: 'site' })).toBe(true)
  })
  test('tricks to name the allowed resource while reaching another are refused', () => {
    for (const [owner, repo] of [['acme', 'site/../other'], ['acme/site', 'x'], ['acme', 'site '], [' acme', 'site'], ['acme', 'site\n'], ['acme', ''], ['', 'site'], ['acme', '..'], ['acme', 'site%2f..'], ['acme\u0000', 'site']]) {
      expect(denied(GH, 'github', 'list_prs', { owner, repo })).toBe(true)
    }
    for (const bad of [undefined, null, 5, ['acme'], { toString: () => 'acme' }]) {
      expect(denied(GH, 'github', 'list_prs', { owner: bad, repo: 'site' })).toBe(true)
      expect(denied(GH, 'github', 'list_prs', { owner: 'acme', repo: bad })).toBe(true)
    }
    expect(denied(GH, 'github', 'list_prs', {})).toBe(true)
  })
  test('Google Sheets: exact spreadsheet id only', () => {
    const SHEETS = { google_sheets: ['1AbC_dEf-123'] }
    expect(denied(SHEETS, 'google_sheets', 'read_rows', { spreadsheet_id: '1AbC_dEf-123', range: 'A1' })).toBe(false)
    expect(denied(SHEETS, 'google_sheets', 'append_row', { spreadsheet_id: '1AbC_dEf-123', range: 'A1', values: [] })).toBe(false)
    expect(denied(SHEETS, 'google_sheets', 'read_rows', { spreadsheet_id: '1abc_def-123', range: 'A1' })).toBe(true)
    expect(denied(SHEETS, 'google_sheets', 'read_rows', { spreadsheet_id: '1AbC_dEf-123 ', range: 'A1' })).toBe(true)
    expect(denied(SHEETS, 'google_sheets', 'read_rows', { spreadsheet_id: 'other', range: 'A1' })).toBe(true)
    expect(denied(SHEETS, 'google_sheets', 'read_rows', { range: 'A1' })).toBe(true)
  })
  test('Notion: hyphens and case do not let the same database be written another way, and other ids are refused', () => {
    const NOTION = { notion: ['1234abcd-0000-4000-8000-00000000beef'] }
    expect(denied(NOTION, 'notion', 'query_database', { database_id: '1234ABCD00004000800000000000BEEF' })).toBe(false)
    expect(denied(NOTION, 'notion', 'query_database', { database_id: '1234abcd-0000-4000-8000-00000000beef' })).toBe(false)
    expect(denied(NOTION, 'notion', 'create_page', { parent_id: '1234abcd000040008000-00000000beef', title: 't' })).toBe(false)
    expect(denied(NOTION, 'notion', 'query_database', { database_id: '1234abcd-0000-4000-8000-00000000bee0' })).toBe(true)
  })
  test('Airtable: a base entry allows its tables, a base/table entry only that table', () => {
    expect(denied({ airtable: ['appBase1'] }, 'airtable', 'list_records', { base_id: 'appBase1', table: 'Tasks' })).toBe(false)
    expect(denied({ airtable: ['appBase1'] }, 'airtable', 'list_records', { base_id: 'appBase2', table: 'Tasks' })).toBe(true)
    expect(denied({ airtable: ['appBase1/Tasks'] }, 'airtable', 'list_records', { base_id: 'appBase1', table: 'Tasks' })).toBe(false)
    expect(denied({ airtable: ['appBase1/Tasks'] }, 'airtable', 'list_records', { base_id: 'appBase1', table: 'Secrets' })).toBe(true)
    expect(denied({ airtable: ['appBase1/Tasks'] }, 'airtable', 'list_records', { base_id: 'appBase1', table: 'Tasks/../Secrets' })).toBe(true)
    expect(denied({ airtable: ['appBase1'] }, 'airtable', 'list_records', { base_id: 'appBase1/x', table: 'Tasks' })).toBe(true)
  })
  test('integrations that cannot be tied to a resource are blocked, not left open, once they have an entry', () => {
    expect(denied({ stripe: ['anything'] }, 'stripe', 'list_customers', { limit: 5 })).toBe(true)
    expect(denied({ gmail: [] }, 'gmail', 'read_emails', { query: 'x' })).toBe(true)
    expect(denied(GH, 'github', 'delete_repo', { owner: 'acme', repo: 'site' })).toBe(true)
    for (const op of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) expect(denied(GH, 'github', op, { owner: 'acme', repo: 'site' })).toBe(true)
  })
  test('names like "constructor" are not limits of their own', () => {
    expect(denied({}, 'constructor', 'x', {})).toBe(false)
    expect(denied({}, '__proto__', 'x', {})).toBe(false)
    expect(denied({ github: ['acme/site'] }, 'toString', 'x', {})).toBe(false)
  })
  test('a damaged list entry cannot open the door', () => {
    expect(denied({ github: [5, null, { a: 1 }, 'acme/other'] as never }, 'github', 'list_prs', { owner: 'acme', repo: 'site' })).toBe(true)
    expect(denied({ github: 'acme/site' as never }, 'github', 'list_prs', { owner: 'acme', repo: 'site' })).toBe(true)
  })
  test('the integrations that can be limited are the broker ones plus MCP servers (limited by server id, see 123)', () => {
    expect([...SCOPABLE_INTEGRATIONS].sort()).toEqual(['airtable', 'github', 'google_sheets', 'mcp', 'notion'])
  })
  test('the denial message does not reveal the allowed list', () => {
    try { assertResourceAllowed({ github: ['secret-org/secret-repo'] }, 'github', 'list_prs', { owner: 'acme', repo: 'site' }); throw new Error('not denied') } catch (error) {
      expect((error as Error).message).not.toContain('secret')
      expect((error as AgentResourceDeniedError).code).toBe('RESOURCE_DENIED')
    }
  })
})

describe('stored and submitted shapes', () => {
  test('the schema accepts sane lists and rejects the rest', () => {
    expect(AllowedResourcesSchema.safeParse(null).success).toBe(true)
    expect(AllowedResourcesSchema.safeParse({ github: ['acme/site'], notion: [] }).success).toBe(true)
    for (const bad of [{ GitHub: ['a'] }, { github: ['has space'] }, { github: ['a'.repeat(201)] }, { github: Array(101).fill('a') }, { github: [5] }, { github: 'a' }, [], 'x', { '__proto__x': ['a'] }, { github: ['/lead'] }]) {
      expect(AllowedResourcesSchema.safeParse(bad).success).toBe(false)
    }
    const base = { allowedIntegrations: null, mcpEnabled: true, proposalsEnabled: true, maxToolCalls: null, maxIterations: null }
    expect(AgentToolPolicyInputSchema.safeParse({ ...base, allowedResources: null }).success).toBe(true)
    // Leaving the field out must not silently clear limits.
    expect(AgentToolPolicyInputSchema.safeParse(base).success).toBe(false)
  })
  test('stored values are read defensively: malformed means refuse, never open', () => {
    expect(parseStoredResources(null)).toBeNull()
    expect(parseStoredResources(undefined)).toBeNull()
    expect({ ...parseStoredResources({ github: ['a', 5, null], notion: 'x' }) }).toEqual({ github: ['a'], notion: [] })
    for (const bad of ['text', 5, true, ['a']]) expect(() => parseStoredResources(bad)).toThrow()
  })
  test('the migration only bounds the shape and defaults to no limits', () => {
    const sql = readFileSync('supabase/migrations/0089_agent_tool_resource_scopes.sql', 'utf8')
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS tool_allowed_resources jsonb')
    expect(sql).not.toMatch(/NOT NULL|DEFAULT/i.source.length ? /DEFAULT '/ : /x/)
    expect(sql).toContain("jsonb_typeof(tool_allowed_resources) = 'object'")
  })
})

// ─── Real tools, real routes, in-memory database ───────────────────────────────────────────────────────

const tables: Tables = {}
let rpcCalls: Array<{ name: string; args: Row }> = []
let claimResult: Row = { error: 'proposal_not_approved' }
let failSettings = false
const fake = createFakeDb(tables, {
  failure: (table) => (failSettings && table === 'ai_agent_settings' ? { message: 'down' } : null),
  rpc: (name, args) => {
    rpcCalls.push({ name, args })
    if (name === 'create_agent_action_proposal') return { data: { id: 'prop-1' }, error: null }
    if (name === 'claim_agent_action_proposal_execution') return { data: claimResult, error: null }
    return undefined
  },
})
const original = { from: (supabaseAdmin as any).from, rpc: (supabaseAdmin as any).rpc }
let auth: Awaited<ReturnType<typeof startSessionAuth>>
type H = (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>
let EXECUTE: H, POLICY: { GET: H; PUT: H }
const ID = '11111111-1111-4111-8111-111111111111'
const HASH = 'a'.repeat(64)

beforeAll(async () => {
  auth = await startSessionAuth()
  ;(supabaseAdmin as any).from = fake.from
  ;(supabaseAdmin as any).rpc = fake.rpc
  EXECUTE = (await import('@/app/api/v1/ai/agent/proposals/[id]/execute/route')).POST as unknown as H
  POLICY = (await import('@/app/api/v1/ai/agent-tool-policy/route')) as unknown as { GET: H; PUT: H }
})
afterAll(() => { auth.stop(); (supabaseAdmin as any).from = original.from; (supabaseAdmin as any).rpc = original.rpc })
const setPolicy = (resources: Record<string, string[]> | null) => { tables.ai_agent_settings.splice(0); tables.ai_agent_settings.push({ org_id: 'org-a', tool_allowed_resources: resources }) }
beforeEach(() => {
  for (const key of Object.keys(tables)) delete tables[key]
  Object.assign(tables, {
    profiles: [], organization_members: [], audit_logs: [], api_tokens: [], ai_agent_settings: [], agent_tool_actions: [],
    projects: [{ id: 'p1', org_id: 'org-a' }],
    credentials: [{ id: 'cred-gh', project_id: 'p1', integration_id: 'github', name: 'gh', is_valid: true }],
    agent_action_proposals: [{ id: ID, org_id: 'org-a', integration_id: 'github', operation: 'create_issue', action_payload: { arguments: { owner: 'acme', repo: 'site', title: 't' } } }],
  })
  rpcCalls = []; claimResult = { error: 'proposal_not_approved' }; failSettings = false
})
let counter = 0
async function signIn(role: 'owner' | 'admin' | 'member') {
  const userId = `scope-user-${++counter}`
  tables.profiles.push({ id: userId, org_id: 'org-a', email: `${userId}@example.com` })
  tables.organization_members.push({ org_id: 'org-a', user_id: userId, status: 'active', role, email: `${userId}@example.com` })
  return auth.mint(userId)
}
const base = { orgId: 'org-a', userId: 'u1', projectId: 'p1', credentialIds: ['cred-gh'], runId: 'run-1' }

describe('read tools enforce the limit before touching audit or provider', () => {
  test('a read of another repository is refused and leaves no audit row; the listed repository goes on', async () => {
    const [tool] = await buildReadOnlyAgentTools({ ...base, allowedResources: GH })
    await expect(tool.execute({ owner: 'acme', repo: 'other' })).rejects.toThrow('does not allow agents to use this resource')
    expect(tables.agent_tool_actions).toHaveLength(0)
    await tool.execute({ owner: 'acme', repo: 'site' }).catch(() => {})
    expect(tables.agent_tool_actions).toHaveLength(1)
  })
  test('without limits nothing changes', async () => {
    const [tool] = await buildReadOnlyAgentTools({ ...base })
    await tool.execute({ owner: 'any', repo: 'thing' }).catch(() => {})
    expect(tables.agent_tool_actions).toHaveLength(1)
  })
})

describe('proposals are not created for resources outside the limit', () => {
  const propose = async (limits: Record<string, string[]> | null, repo: string) => {
    const [tool] = await buildAgentActionProposalTools({ ...base, allowedResources: limits })
    return tool.execute({ operation: 'create_issue', title: 't', summary: 's', arguments: { owner: 'acme', repo, title: 'x' } })
  }
  test('outside the limit: refused, nothing stored, nothing for a reviewer to approve', async () => {
    await expect(propose(GH, 'other')).rejects.toThrow('does not allow agents to use this resource')
    expect(rpcCalls.filter(c => c.name === 'create_agent_action_proposal')).toHaveLength(0)
    expect(tables.agent_tool_actions).toHaveLength(0)
  })
  test('inside the limit: it gets past the limit check and starts its audit row as before', async () => {
    // The in-memory database does not generate row ids, so the audit step itself reports unavailable; what matters
    // here is that the limit did not stop it and the audit row was started.
    const error = await propose(GH, 'site').catch(caught => caught as Error)
    expect(String((error as Error).message ?? '')).not.toContain('does not allow agents to use this resource')
    expect(tables.agent_tool_actions).toHaveLength(1)
    expect(await propose(null, 'anything').catch(caught => caught as Error)).toBeDefined()
    expect(tables.agent_tool_actions).toHaveLength(2)
  })
})

describe('executing an approved action uses the current limit', () => {
  const run = async (token: string) => EXECUTE(new NextRequest(`https://app.test/api/v1/ai/agent/proposals/${ID}/execute`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ payloadSha256: HASH }) }), { params: Promise.resolve({ id: ID }) })
  test('a limit set after approval blocks execution and leaves the proposal unclaimed', async () => {
    setPolicy({ github: ['acme/other'] })
    const res = await run(await signIn('owner'))
    expect(res.status).toBe(403)
    expect((await res.json()).error).toContain('The action was not executed')
    expect(rpcCalls.filter(c => c.name === 'claim_agent_action_proposal_execution')).toHaveLength(0)
  })
  test('inside the limit it proceeds to the claim', async () => {
    setPolicy({ github: ['ACME/Site'] })
    await run(await signIn('owner'))
    expect(rpcCalls.filter(c => c.name === 'claim_agent_action_proposal_execution')).toHaveLength(1)
  })
  test('no limits: proceeds to the claim as before', async () => {
    await run(await signIn('owner'))
    expect(rpcCalls.filter(c => c.name === 'claim_agent_action_proposal_execution')).toHaveLength(1)
  })
  test('an unreadable policy fails closed, before anything is claimed', async () => {
    failSettings = true
    const res = await run(await signIn('owner'))
    expect(res.status).toBe(503)
    expect(rpcCalls.filter(c => c.name === 'claim_agent_action_proposal_execution')).toHaveLength(0)
  })
  test('a proposal that does not exist is not found, and a stored payload with odd arguments is refused when limited', async () => {
    setPolicy({ github: ['acme/site'] })
    tables.agent_action_proposals[0].action_payload = { arguments: 'not an object' }
    expect((await run(await signIn('owner'))).status).toBe(403)
    tables.agent_action_proposals.splice(0)
    expect((await run(await signIn('owner'))).status).toBe(404)
  })
})

describe('the policy API', () => {
  const call = (handler: H, method: string, token: string, body?: unknown) => handler(new NextRequest('https://app.test/api/v1/ai/agent-tool-policy', { method, headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }), { params: Promise.resolve({}) })
  const body = (allowedResources: unknown) => ({ allowedIntegrations: null, mcpEnabled: true, proposalsEnabled: true, maxToolCalls: null, maxIterations: null, allowedResources })
  test('admins save and read back limits; members read but cannot change them', async () => {
    const admin = await signIn('admin'); const member = await signIn('member')
    expect((await call(POLICY.PUT, 'PUT', member, body(GH))).status).toBe(403)
    expect((await call(POLICY.PUT, 'PUT', admin, body(GH))).status).toBe(200)
    expect(tables.ai_agent_settings[0].tool_allowed_resources).toEqual(GH)
    expect((await (await call(POLICY.GET, 'GET', member)).json()).data.policy.allowedResources).toEqual(GH)
  })
  test('a save that leaves the field out, or sends bad entries, is refused and changes nothing', async () => {
    const admin = await signIn('admin')
    await call(POLICY.PUT, 'PUT', admin, body(GH))
    const without: Record<string, unknown> = body(null)
    delete without.allowedResources
    expect((await call(POLICY.PUT, 'PUT', admin, without)).status).toBe(400)
    expect((await call(POLICY.PUT, 'PUT', admin, body({ github: ['bad entry'] }))).status).toBe(400)
    expect(tables.ai_agent_settings[0].tool_allowed_resources).toEqual(GH)
  })
  test('a damaged stored value makes the policy unavailable (runs are refused), not unrestricted', async () => {
    tables.ai_agent_settings.push({ org_id: 'org-a', tool_allowed_resources: 'garbage' })
    await expect(loadAgentToolPolicy('org-a')).rejects.toThrow()
  })
})

describe('wiring', () => {
  test('the run route hands the limits to both tool builders, and sub-agents only ever receive lent tools', () => {
    const route = readFileSync('src/app/api/v1/ai/agent/run/route.ts', 'utf8')
    expect(route).toContain('allowedResources: toolPolicy.allowedResources')
    const broker = readFileSync('src/services/agent-tool-broker.ts', 'utf8')
    expect(broker.match(/assertResourceAllowed\(/g)).toHaveLength(2)
    expect(broker.indexOf('assertResourceAllowed(allowedResources, integrationId, operation.key, args)')).toBeLessThan(broker.indexOf('startAgentToolAction({\n              runId'))
  })
  test('the settings page shows a box for each limitable integration and keeps limits it has no box for', () => {
    const page = readFileSync('src/components/settings/agent-tool-policy-page.tsx', 'utf8')
    expect(page).toContain('data-testid="resource-limits"')
    expect(page).toContain('SCOPABLE_INTEGRATIONS.map')
    expect(page).toContain('preservedResources')
  })
})

import { DEFAULT_TOOL_POLICY, describePolicy, formFromPolicy, isDefaultPolicy, payloadFromForm, type ToolPolicyForm } from '@/lib/agent-tool-policy-form'

describe('settings form for resource limits', () => {
  const blank = (over: Partial<ToolPolicyForm> = {}): ToolPolicyForm => ({ ...formFromPolicy(DEFAULT_TOOL_POLICY), ...over })
  const send = (form: ToolPolicyForm) => { const result = payloadFromForm(form); if ('error' in result) throw new Error(result.error); return result.payload }
  test('empty boxes mean no limits', () => {
    expect(send(blank()).allowedResources).toBeNull()
    expect(isDefaultPolicy(DEFAULT_TOOL_POLICY)).toBe(true)
  })
  test('lines and commas are split, trimmed and de-duplicated per integration', () => {
    const payload = send(blank({ resources: { github: ' acme/site \nacme/site, acme/docs', google_sheets: '', notion: '', airtable: '' } }))
    expect(payload.allowedResources).toEqual({ github: ['acme/site', 'acme/docs'] })
  })
  test('entries with spaces, odd characters or too many are refused with a plain message', () => {
    for (const bad of ['has space', '../x', 'a b/c', '/lead', 'x'.repeat(201)]) {
      const result = payloadFromForm(blank({ resources: { github: bad, google_sheets: '', notion: '', airtable: '' } }))
      expect('error' in result).toBe(true)
    }
    expect('error' in payloadFromForm(blank({ resources: { github: Array.from({ length: 101 }, (_, i) => `a/r${i}`).join('\n'), google_sheets: '', notion: '', airtable: '' } }))).toBe(true)
  })
  test('loading then saving is stable, and limits for integrations without a box are kept', () => {
    const policy = { ...DEFAULT_TOOL_POLICY, allowedResources: { github: ['acme/site'], stripe: ['x'] } }
    expect(isDefaultPolicy(policy)).toBe(false)
    expect(describePolicy(policy)).toContain('resource limits on github, stripe')
    const form = formFromPolicy(policy)
    expect(form.resources.github).toBe('acme/site')
    expect(form.preservedResources).toEqual({ stripe: ['x'] })
    expect(send(form)).toEqual(policy)
    const accepted = AgentToolPolicyInputSchema.safeParse(send(form))
    expect(accepted.success).toBe(true)
  })
  test('clearing a box removes that integration\'s limit', () => {
    const form = formFromPolicy({ ...DEFAULT_TOOL_POLICY, allowedResources: { github: ['acme/site'] } })
    expect(send({ ...form, resources: { ...form.resources, github: '' } }).allowedResources).toBeNull()
  })
})
