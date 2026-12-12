import crypto from 'node:crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { NextRequest } from 'next/server'
import { supabaseAdmin } from '@/lib/db'
import { encryptCredential } from '@/services/credential-vault'
import { createFakeDb, startSessionAuth, type Row, type Tables } from './session-route-fixture'
import { isProviderApiPath, mockProviderDns } from './provider-test-dns'

mockProviderDns()

// Full-route delegation: the REAL agent-run route, the REAL tool broker (real
// credential decryption, scope re-checks and audit rows), the REAL delegation
// tool and the REAL budget calls. Only the database (in memory) and outbound
// HTTP (provider and Airtable/GitHub endpoints) are replaced.

process.env.CREDENTIAL_ENCRYPTION_KEY = 'ab'.repeat(32)
const AIRTABLE_SECRET = 'patAirtableSecretValue123456'

const tables: Tables = {}
const rpcLog: Array<{ name: string; args: Row }> = []
let actionCounter = 0
let interruptDelegationBeforeFinish = false
let interruptRootBeforeDelegationStart = false
const fake = createFakeDb(tables, {
  rpc: (name, args) => {
    rpcLog.push({ name, args })
    if (name === 'reserve_ai_run_budget_with_attribution') {
      tables.ai_budget_reservations.push({ org_id: args.p_org_id, run_id: args.p_run_id, reserved_tokens: args.p_requested_tokens, status: 'reserved', operation: args.p_operation, provider: args.p_provider, model: args.p_model, created_at: new Date().toISOString() })
      return { data: [{ allowed: true, daily_limit: 1_000_000, used_tokens: 10, remaining_tokens: 999_990 }], error: null }
    }
    if (name === 'get_ai_month_usage') return { data: 0, error: null }
    if (name === 'get_ai_pricing_profile') return { data: [], error: null }
    // The run records its settlement evidence before it finalizes (migration 0076).
    if (name === 'record_ai_run_pending_settlement') return { data: true, error: null }
    if (name === 'finalize_ai_run_cost_v3') return { data: true, error: null }
    return undefined
  },
})
// The shared fake does not generate ids on insert; the tool-audit helper reads one back.
const from = (table: string) => {
  const builder = fake.from(table)
  if (table === 'agent_runs') {
    const select = builder.select.bind(builder)
    builder.select = (...args: unknown[]) => {
      if (interruptRootBeforeDelegationStart) {
        const root = tables.agent_runs.find(item => item.status === 'running')
        if (root) Object.assign(root, { status: 'failed', error_code: 'RUN_INTERRUPTED', finished_at: new Date().toISOString() })
        interruptRootBeforeDelegationStart = false
      }
      return select(...args)
    }
    return builder
  }
  if (table === 'agent_delegation_runs') {
    const update = builder.update.bind(builder)
    builder.update = (row: Row) => {
      // Simulate the recovery sweep winning immediately before the original
      // request attempts to publish its late result.
      if (interruptDelegationBeforeFinish) {
        const child = tables.agent_delegation_runs.find(item => item.status === 'running')
        if (child?.status === 'running') {
          child.status = 'failed'
          child.error_code = 'RUN_INTERRUPTED'
          child.finished_at = new Date().toISOString()
        }
        interruptDelegationBeforeFinish = false
      }
      return update(row)
    }
    return builder
  }
  if (table !== 'agent_tool_actions') return builder
  const insert = builder.insert.bind(builder)
  builder.insert = (row: Row) => insert({ ...row, id: `act-${++actionCounter}` })
  return builder
}

let auth: Awaited<ReturnType<typeof startSessionAuth>>
const original = { from: (supabaseAdmin as any).from, rpc: (supabaseAdmin as any).rpc, fetch: globalThis.fetch }
type H = (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>
let RUN: H
let providerBodies: Array<{ messages: Array<{ role: string; content: string }>; tools?: Array<{ function: { name: string } }> }> = []
let outbound: Array<{ url: string; auth: string | null }> = []
let script: Array<{ text?: string; toolCalls?: Array<{ name: string; args: unknown }> }> = []
let airtableStatus = 200

const completion = (turn: (typeof script)[number], i: number) => ({
  id: `chatcmpl_${i}`,
  choices: [{ message: { content: turn.text ?? '', tool_calls: (turn.toolCalls ?? []).map((c, k) => ({ id: `call_${i}_${k}`, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.args) } })) }, finish_reason: turn.toolCalls?.length ? 'tool_calls' : 'stop' }],
  usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
})

beforeAll(async () => {
  auth = await startSessionAuth()
  ;(supabaseAdmin as any).from = from
  ;(supabaseAdmin as any).rpc = fake.rpc
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (isProviderApiPath(url, '/v1/chat/completions')) {
      providerBodies.push(JSON.parse(String(init?.body)))
      const turn = script[Math.min(providerBodies.length - 1, script.length - 1)] ?? { text: 'ok' }
      return new Response(JSON.stringify(completion(turn, providerBodies.length)), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (url.startsWith('https://api.airtable.com') || url.startsWith('https://api.github.com')) {
      outbound.push({ url, auth: new Headers(init?.headers).get('authorization') })
      return airtableStatus === 200
        ? new Response(JSON.stringify({ records: [{ id: 'rec1', fields: { Name: 'Alpha' } }, { id: 'rec2', fields: { Name: 'Beta' } }] }), { status: 200, headers: { 'content-type': 'application/json' } })
        : new Response(JSON.stringify({ error: 'upstream broke' }), { status: airtableStatus, headers: { 'content-type': 'application/json' } })
    }
    return original.fetch(input, init)
  }) as typeof fetch
  RUN = (await import('@/app/api/v1/ai/agent/run/route')).POST as unknown as H
})
afterAll(() => { auth.stop(); (supabaseAdmin as any).from = original.from; (supabaseAdmin as any).rpc = original.rpc; globalThis.fetch = original.fetch })

const credential = (id: string, integration: string, projectId = 'proj-a', orgId = 'org-a'): Row => ({
  id, project_id: projectId, integration_id: integration, name: id, is_valid: true, auth_type: 'api_key',
  encrypted_data: encryptCredential({ apiKey: AIRTABLE_SECRET, token: AIRTABLE_SECRET }), projects: { org_id: orgId },
})
const suffix = (id: string) => crypto.createHash('sha256').update(id).digest('hex').slice(0, 8)
const READ = `read_airtable_list_records_${suffix('cred-at')}`
const GH_PROPOSE = `propose_action_github_${suffix('cred-gh')}`

let counter = 0
beforeEach(() => {
  for (const key of Object.keys(tables)) delete tables[key]
  Object.assign(tables, {
    organizations: [{ id: 'org-a', plan: 'free', subscription_status: null, current_period_end: null, plan_code: null }, { id: 'org-b', plan: 'free', subscription_status: null, current_period_end: null, plan_code: null }],
    profiles: [], organization_members: [], audit_logs: [], api_tokens: [], ai_model_policies: [], agent_runs: [], ai_budget_reservations: [],
    ai_agent_settings: [{ org_id: 'org-a', memory_enabled: false, delegation_enabled: true }], agent_delegation_runs: [], agent_tool_actions: [], agent_memories: [],
    projects: [{ id: 'proj-a', org_id: 'org-a' }, { id: 'proj-b', org_id: 'org-b' }],
    // The shared fake ignores `in(...)`, so each test seeds only the project credentials it selects.
    credentials: [credential('cred-at', 'airtable'), credential('cred-b', 'airtable', 'proj-b', 'org-b')],
  })
  rpcLog.length = 0; providerBodies = []; outbound = []; script = [{ text: 'done' }]; airtableStatus = 200; actionCounter = 0; interruptDelegationBeforeFinish = false; interruptRootBeforeDelegationStart = false
})

async function signIn(role: 'owner' | 'admin' | 'member', orgId = 'org-a') {
  const userId = `user-${++counter}`
  tables.profiles.push({ id: userId, org_id: orgId, email: `${userId}@example.com` })
  tables.organization_members.push({ org_id: orgId, user_id: userId, status: 'active', role, email: `${userId}@example.com` })
  return { userId, token: await auth.mint(userId) }
}
const run = (token: string, extra: Row = {}) => RUN(new NextRequest('https://app.test/api/v1/ai/agent/run', {
  method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
  body: JSON.stringify({ provider: 'openai', model: 'gpt-4o-mini', apiKey: 'sk-test', systemPrompt: 'PARENT-ONLY-PERSONA', userMessage: 'PARENT-SECRET-QUESTION summarise tasks', maxTokens: 500, maxIterations: 6, projectId: 'proj-a', credentialIds: ['cred-at'], delegation: true, ...extra }),
}), { params: Promise.resolve({}) })
const toolNames = (i: number) => (providerBodies[i]?.tools ?? []).map(t => t.function.name).sort()
const reserved = () => rpcLog.filter(r => r.name === 'reserve_ai_run_budget_with_attribution')
const settled = () => rpcLog.filter(r => r.name === 'finalize_ai_run_cost_v3')

describe('delegation through the real run route and real tool broker', () => {
  test('a child reads through the real broker tool, and everything is attributed, budgeted and audited', async () => {
    script = [
      { toolCalls: [{ name: 'delegate_task', args: { task: 'List the Tasks table', tools: [READ] } }] },
      { toolCalls: [{ name: READ, args: { base_id: 'appBase1234567AB', table: 'Tasks' } }] },
      { text: 'child summary: two records, Alpha and Beta' },
      { text: 'parent done: Alpha and Beta' },
    ]
    const { token, userId } = await signIn('owner')
    const res = await run(token)
    expect(res.status).toBe(200)
    const data = (await res.json()).data
    expect(data.finalAnswer).toBe('parent done: Alpha and Beta')
    expect(data.toolPolicy.enabledTools).toContain('delegate_task')
    expect(data.toolPolicy.enabledTools).toContain(READ)

    // The child used the real tool with the real, decrypted credential; the secret never reached a model.
    expect(outbound).toHaveLength(1)
    expect(outbound[0].url).toContain('https://api.airtable.com/v0/appBase1234567AB/Tasks')
    expect(outbound[0].auth).toBe(`Bearer ${AIRTABLE_SECRET}`)
    expect(JSON.stringify(providerBodies)).not.toContain(AIRTABLE_SECRET)

    // The child saw only its task and its tools, never the parent's persona, question or the parent's other tools.
    const child = providerBodies[1]
    const childText = JSON.stringify(child.messages)
    expect(childText).toContain('List the Tasks table')
    expect(childText).not.toContain('PARENT-ONLY-PERSONA')
    expect(childText).not.toContain('PARENT-SECRET-QUESTION')
    // Besides the lent read tool, each agent holds delegation and its own shared task-board tool; nothing else.
    expect(toolNames(1)).toEqual(['delegate_task', 'task_board', READ].sort())
    expect(toolNames(0)).toEqual(['delegate_task', 'task_board', READ].sort())

    // Budget: the parent and the child each reserved once and were each settled once.
    expect(reserved()).toHaveLength(2)
    expect(settled()).toHaveLength(2)
    expect(new Set(reserved().map(r => r.args.p_run_id)).size).toBe(2)
    expect(settled().map(r => r.args.p_run_id).sort()).toEqual(reserved().map(r => r.args.p_run_id).sort())

    // Provenance: one child row linked to this run, no prompts in it; the read tool left a durable audit row.
    expect(tables.agent_delegation_runs).toHaveLength(1)
    expect(tables.agent_delegation_runs[0]).toMatchObject({ org_id: 'org-a', parent_run_id: data.runId, depth: 1, status: 'completed', tool_names: [READ] })
    expect(JSON.stringify(tables.agent_delegation_runs)).not.toMatch(/Tasks table|PARENT/)
    expect(tables.agent_tool_actions).toHaveLength(1)
    expect(tables.agent_tool_actions[0]).toMatchObject({ run_id: data.runId, org_id: 'org-a', user_id: userId, tool_name: READ, status: 'succeeded' })
  })

  test('a swept root fences a child handoff before any child provider call', async () => {
    script = [
      { toolCalls: [{ name: 'delegate_task', args: { task: 'List the Tasks table', tools: [READ] } }] },
      { text: 'parent should not continue after recovery' },
    ]
    const { token } = await signIn('owner')
    interruptRootBeforeDelegationStart = true
    const res = await run(token)
    expect(res.status).toBe(409)
    expect((await res.json()).code).toBe('RUN_INTERRUPTED')
    expect(providerBodies).toHaveLength(1)
    expect(tables.agent_delegation_runs).toHaveLength(0)
    expect(tables.agent_runs[0]).toMatchObject({ status: 'failed', error_code: 'RUN_INTERRUPTED' })
    expect(settled().some(item => item.args.p_status === 'failed')).toBe(true)
  })

  test('a late child result cannot overwrite a recovery sweep interruption', async () => {
    script = [
      { toolCalls: [{ name: 'delegate_task', args: { task: 'List the Tasks table', tools: [READ] } }] },
      { text: 'child completed after recovery' },
      { text: 'parent received the child result' },
    ]
    const { token } = await signIn('owner')
    interruptDelegationBeforeFinish = true
    const res = await run(token)
    expect(res.status).toBe(200)
    expect(tables.agent_delegation_runs).toHaveLength(1)
    expect(tables.agent_delegation_runs[0]).toMatchObject({ status: 'failed', error_code: 'RUN_INTERRUPTED' })
    expect(tables.agent_delegation_runs[0].finished_at).toBeTruthy()
    // The fenced result is returned as a failure to the parent, and the child
    // reservation is settled as failed (retaining its reserved budget).
    expect(JSON.stringify(providerBodies[2].messages)).toContain('RUN_INTERRUPTED')
    expect(settled().some(item => item.args.p_run_id === tables.agent_delegation_runs[0].child_run_id && item.args.p_status === 'failed')).toBe(true)
  })

  test('an approval-proposal tool cannot be lent to a child, so no child runs and nothing is proposed', async () => {
    script = [
      { toolCalls: [{ name: 'delegate_task', args: { task: 'Open an issue', tools: [GH_PROPOSE] } }] },
      { text: 'parent gave up delegating' },
    ]
    tables.credentials = [credential('cred-gh', 'github')]
    const { token } = await signIn('owner')
    const res = await run(token, { credentialIds: ['cred-gh'] })
    expect(res.status).toBe(200)
    expect((await res.json()).data.toolPolicy.enabledTools).toContain(GH_PROPOSE)
    expect(providerBodies).toHaveLength(2)
    expect(JSON.stringify(providerBodies[1].messages)).toContain('refused')
    expect(reserved()).toHaveLength(1)
    expect(tables.agent_delegation_runs).toHaveLength(0)
    expect(rpcLog.some(r => r.name === 'create_agent_action_proposal')).toBe(false)
    expect(outbound).toHaveLength(0)
  })

  test('the memory-suggestion tool is never lent to a child, even when memory and delegation are both on', async () => {
    tables.ai_agent_settings[0].memory_enabled = true
    script = [
      { toolCalls: [{ name: 'delegate_task', args: { task: 'Remember something', tools: ['propose_memory'] } }] },
      { text: 'parent continues' },
    ]
    const { token } = await signIn('owner')
    const res = await run(token, { useMemory: true })
    expect(res.status).toBe(200)
    const data = (await res.json()).data
    expect(data.toolPolicy.enabledTools).toContain('propose_memory')
    // The parent has the tool, but the child never ran and nothing was stored.
    expect(providerBodies).toHaveLength(2)
    expect(JSON.stringify(providerBodies[1].messages)).toContain('refused')
    expect(tables.agent_delegation_runs).toHaveLength(0)
    expect(tables.agent_memories).toHaveLength(0)
  })

  test('a failing read inside the child is data for the child and the parent, not a failed run', async () => {
    airtableStatus = 500
    script = [
      { toolCalls: [{ name: 'delegate_task', args: { task: 'List the Tasks table', tools: [READ] } }] },
      { toolCalls: [{ name: READ, args: { base_id: 'appBase1234567AB', table: 'Tasks' } }] },
      { text: 'child could not read the table' },
      { text: 'parent reports the problem' },
    ]
    const { token } = await signIn('admin')
    const res = await run(token)
    expect(res.status).toBe(200)
    expect((await res.json()).data.finalAnswer).toBe('parent reports the problem')
    expect(tables.agent_tool_actions[0]).toMatchObject({ status: 'failed', error_code: 'TOOL_EXECUTION_FAILED' })
    expect(tables.agent_delegation_runs[0].status).toBe('completed')
    expect(settled()).toHaveLength(2)
  })
})

describe('refusals happen before any model or tool is used', () => {
  test('the organization switch, the role and the credential scope are all enforced on the full route', async () => {
    const member = await signIn('member')
    // A member cannot hand project credentials to an agent at all.
    expect((await run(member.token)).status).toBe(403)

    const owner = await signIn('owner')
    tables.ai_agent_settings[0].delegation_enabled = false
    const off = await run(owner.token)
    expect(off.status).toBe(403)
    expect((await off.json()).code).toBe('AGENT_DELEGATION_DISABLED')
    tables.ai_agent_settings[0].delegation_enabled = true

    // A project and credential from another organization are not reachable.
    const foreign = await run(owner.token, { projectId: 'proj-b', credentialIds: ['cred-b'] })
    expect(foreign.status).toBe(403)

    expect(providerBodies).toHaveLength(0)
    expect(outbound).toHaveLength(0)
    expect(reserved()).toHaveLength(0)
  })

  test('delegation with no read tool to lend is refused', async () => {
    tables.credentials = [credential('cred-slack', 'slack')]
    const { token } = await signIn('owner')
    const res = await run(token, { credentialIds: ['cred-slack'] })
    expect(res.status).toBe(400)
    expect(providerBodies).toHaveLength(0)
  })
})

describe('organization agent tool policy, enforced by the real run route', () => {
  const setPolicy = (policy: Row, orgId = 'org-a') => {
    const row = tables.ai_agent_settings.find(r => r.org_id === orgId)
    if (row) Object.assign(row, policy)
    else tables.ai_agent_settings.push({ org_id: orgId, memory_enabled: false, delegation_enabled: false, ...policy })
  }
  const refusedBeforeAnything = () => {
    expect(providerBodies).toHaveLength(0)
    expect(reserved()).toHaveLength(0)
    expect(outbound).toHaveLength(0)
  }

  test('with no policy set nothing changes: any integration, MCP and proposals stay available', async () => {
    tables.credentials = [credential('cred-gh', 'github')]
    const { token } = await signIn('owner')
    const res = await run(token, { credentialIds: ['cred-gh'], delegation: false })
    expect(res.status).toBe(200)
    expect((await res.json()).data.toolPolicy.enabledTools).toContain(GH_PROPOSE)
  })

  test('an integration outside the allowed list is refused before any model, budget or provider call', async () => {
    setPolicy({ tool_allowed_integrations: ['github'] })
    const { token } = await signIn('owner')
    const res = await run(token)
    expect(res.status).toBe(403)
    expect((await res.json()).code).toBe('AGENT_POLICY_INTEGRATION_DENIED')
    refusedBeforeAnything()
  })

  test('an empty allowed list allows nothing, and a listed integration works', async () => {
    const { token } = await signIn('owner')
    setPolicy({ tool_allowed_integrations: [] })
    expect((await run(token)).status).toBe(403)
    setPolicy({ tool_allowed_integrations: ['airtable'] })
    expect((await run(token)).status).toBe(200)
  })

  test('proposals switched off: the agent gets read tools only', async () => {
    tables.credentials = [credential('cred-gh', 'github')]
    setPolicy({ tool_proposals_enabled: false })
    const { token } = await signIn('owner')
    const res = await run(token, { credentialIds: ['cred-gh'], delegation: false })
    expect(res.status).toBe(200)
    const enabled = (await res.json()).data.toolPolicy.enabledTools as string[]
    expect(enabled.some(name => name.startsWith('propose_action_'))).toBe(false)
    expect(enabled.some(name => name.startsWith('read_github_'))).toBe(true)
  })

  test('MCP switched off: a run that asks for MCP servers is refused before anything is looked up', async () => {
    setPolicy({ tool_mcp_enabled: false })
    const { token } = await signIn('owner')
    const res = await run(token, { mcpServerIds: ['mcp-1'], delegation: false })
    expect(res.status).toBe(403)
    expect((await res.json()).code).toBe('AGENT_POLICY_MCP_DISABLED')
    refusedBeforeAnything()
  })

  test('the iteration cap refuses a larger request and allows one at the cap', async () => {
    setPolicy({ tool_max_iterations: 3 })
    const { token } = await signIn('owner')
    const over = await run(token, { maxIterations: 4 })
    expect(over.status).toBe(403)
    expect((await over.json()).code).toBe('AGENT_POLICY_MAX_ITERATIONS')
    refusedBeforeAnything()
    expect((await run(token, { maxIterations: 3 })).status).toBe(200)
  })

  test('the tool-call cap is shared with sub-agents: the child cannot exceed what the parent left', async () => {
    const turns = [
      { toolCalls: [{ name: READ, args: { base_id: 'appBase1234567AB', table: 'Tasks' } }] },
      { toolCalls: [{ name: 'delegate_task', args: { task: 'read again', tools: [READ] } }] },
      { toolCalls: [{ name: READ, args: { base_id: 'appBase1234567AB', table: 'Tasks' } }] },
      { text: 'child result' },
      { text: 'parent done' },
    ]
    const { token } = await signIn('owner')

    script = turns
    expect((await run(token)).status).toBe(200)
    expect(outbound).toHaveLength(2)

    providerBodies = []; outbound = []; script = turns
    setPolicy({ tool_max_calls: 1 })
    const res = await run(token)
    expect(res.status).toBe(200)
    expect(outbound).toHaveLength(1)
    expect(JSON.stringify(providerBodies[3].messages)).toContain('tool call limit')
  })

  test('a run that asks for no tools does not read the policy at all', async () => {
    const real = (supabaseAdmin as any).from
    let policyReads = 0
    ;(supabaseAdmin as any).from = (table: string) => { if (table === 'ai_agent_settings') policyReads += 1; return real(table) }
    try {
      const { token } = await signIn('member')
      expect((await run(token, { projectId: undefined, credentialIds: undefined, delegation: false })).status).toBe(200)
      expect(policyReads).toBe(0)
    } finally { (supabaseAdmin as any).from = real }
  })

  test('another organization\'s policy does not apply to this one', async () => {
    setPolicy({ tool_allowed_integrations: [], tool_max_iterations: 1 }, 'org-b')
    const { token } = await signIn('owner')
    expect((await run(token)).status).toBe(200)
  })

  test('if the policy cannot be read the run is refused (fail closed)', async () => {
    const real = (supabaseAdmin as any).from
    ;(supabaseAdmin as any).from = (table: string) => {
      if (table !== 'ai_agent_settings') return real(table)
      const failing: any = { select: () => failing, eq: () => failing, maybeSingle: async () => ({ data: null, error: { message: 'database unavailable' } }) }
      return failing
    }
    try {
      const { token } = await signIn('owner')
      // delegation off, so the agent-settings lookup is not read and only the policy read can refuse the run
      const res = await run(token, { delegation: false })
      expect(res.status).toBe(503)
      const body = await res.json()
      expect(body.error).toContain('tool policy')
      expect(JSON.stringify(body)).not.toContain('database unavailable')
      refusedBeforeAnything()
    } finally { (supabaseAdmin as any).from = real }
  })
})
