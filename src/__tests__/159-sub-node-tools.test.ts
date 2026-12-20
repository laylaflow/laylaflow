import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import crypto from 'node:crypto'
import { readFileSync } from 'node:fs'
import { supabaseAdmin } from '@/lib/db'
import type { WorkflowDefinition, WorkflowEdge, WorkflowNode } from '@/lib/types'
import { ATTACHMENT_PORTS, TOOL_INTEGRATIONS, TOOL_MAX_PER_STEP, attachmentPortFor, foldAttachments, isPortHandle, portsFor, readAttachments, readToolBindings, validateAttachmentConnection } from '@/lib/sub-nodes'
import { autoLayoutWorkflow } from '@/lib/auto-layout'
import { SAFE_AGENT_READ_OPERATIONS, SAFE_AGENT_PROPOSAL_OPERATIONS } from '@/services/agent-tool-broker'
import { validateWorkflowDAG } from '@/services/dag-validator'
import { estimateWorkflowAiNodeBudget } from '@/services/ai-budget'
import { buildAgentTrainingPrompt, readAgentTrainingExamples } from '@/lib/agent-training'
import { buildAgentVerificationPrompt } from '@/lib/agent-profile'
import { executeNode } from '@/services/execution-engine'
import type { Row, Tables } from './session-route-fixture'
import { isProviderApiPath, mockProviderDns } from './provider-test-dns'

mockProviderDns()

// Tool sub-nodes: an AI step may read through lent project credentials, and ask for a change only as an approval
// proposal. These tests run the real step executor and the real loop against an in-memory database and a stubbed model.

const node = (id: string, type: string, data: Record<string, unknown> = {}): WorkflowNode => ({ id, type: type as WorkflowNode['type'], position: { x: 0, y: 0 }, data })
const edge = (id: string, source: string, target: string, extra: Partial<WorkflowEdge> = {}): WorkflowEdge => ({ id, source, target, ...extra })
const plugTool = (id: string, source: string, target: string) => edge(id, source, target, { sourceHandle: 'attach', targetHandle: 'tools' })

const def = (tools: Array<Record<string, unknown>>, ai: Record<string, unknown> = {}): WorkflowDefinition => ({
  nodes: [node('hook', 'webhook_trigger', { path: 'x', method: 'POST' }), node('ai', 'ai_agent', { provider: 'openai', model: 'gpt-4o-mini', userMessage: 'check the open pull requests', ...ai }), ...tools.map((data, i) => node(`t${i}`, 'tool', data))],
  edges: [edge('e1', 'hook', 'ai'), ...tools.map((_, i) => plugTool(`p${i}`, `t${i}`, 'ai'))], variables: [],
})
const GH = { label: 'GitHub', credentialId: 'cred-gh', proposals: false }

describe('folding Tool sub-nodes into their step', () => {
  test('each Tool becomes a binding on the step; the sub-nodes and connections disappear', () => {
    const folded = foldAttachments(def([GH, { credentialId: 'cred-notion', proposals: true }]))
    expect(folded.nodes.map(n => n.id)).toEqual(['hook', 'ai'])
    expect(folded.edges.map(e => e.id)).toEqual(['e1'])
    expect(folded.nodes[1].data.toolBindings).toEqual([{ credentialId: 'cred-gh', proposals: false }, { credentialId: 'cred-notion', proposals: true }])
  })
  test('a Tool with no credential, a repeated credential, or a damaged one adds nothing; at most five are kept', () => {
    expect(foldAttachments(def([{ credentialId: '' }])).nodes[1].data.toolBindings).toBeUndefined()
    expect(foldAttachments(def([GH, GH])).nodes[1].data.toolBindings).toEqual([{ credentialId: 'cred-gh', proposals: false }])
    expect(readToolBindings([{ credentialId: 'bad id with spaces' }, { credentialId: { a: 1 } }, null, 'x', { credentialId: 'ok', proposals: 'yes' }])).toEqual([{ credentialId: 'ok', proposals: false }])
    expect(readToolBindings(Array.from({ length: 9 }, (_, i) => ({ credentialId: `c${i}` })))).toHaveLength(TOOL_MAX_PER_STEP)
    expect(readToolBindings('nope')).toEqual([])
  })
  test('tool bindings written straight onto a step (no Tool node) are removed, with or without other sub-nodes', () => {
    const plain: WorkflowDefinition = { nodes: [node('ai', 'ai_agent', { userMessage: 'hi', toolBindings: [{ credentialId: 'cred-gh', proposals: true }] })], edges: [], variables: [] }
    expect(foldAttachments(plain).nodes[0].data.toolBindings).toBeUndefined()
    const mixed = def([]); mixed.nodes[1].data.toolBindings = [{ credentialId: 'cred-gh', proposals: true }]; mixed.nodes.push(node('cm', 'chat_model', { model: 'gpt-4o' })); mixed.edges.push(edge('pm', 'cm', 'ai', { sourceHandle: 'attach', targetHandle: 'model' }))
    expect(foldAttachments(mixed).nodes.find(n => n.id === 'ai')!.data.toolBindings).toBeUndefined()
  })
  test('plug-in rules: Tools fit only the Tools port, up to five, only on an AI step', () => {
    const six = def(Array.from({ length: 6 }, (_, i) => ({ credentialId: `c${i}` })))
    expect(readAttachments(six).issues.join('|')).toContain('accepts at most 5 Tools')
    const wrong = def([GH]); wrong.edges[1] = edge('p0', 't0', 'ai', { sourceHandle: 'attach', targetHandle: 'memory' })
    expect(readAttachments(wrong).issues.join('|')).toContain('cannot plug into the Memory port')
    expect(validateAttachmentConnection({ source: 't0', target: 'ai', sourceHandle: 'attach', targetHandle: 'model' }, { nodes: def([GH]).nodes, edges: [edge('e1', 'hook', 'ai')] })).toContain('takes a Chat Model')
    expect(validateAttachmentConnection({ source: 't0', target: 'ai', sourceHandle: 'attach', targetHandle: 'tools' }, { nodes: def([GH]).nodes, edges: [edge('e1', 'hook', 'ai')] })).toBeNull()
    const onSet: WorkflowDefinition = { nodes: [node('s', 'set_variable'), node('t0', 'tool', GH)], edges: [plugTool('e', 't0', 's')], variables: [] }
    expect(readAttachments(onSet).issues.join('|')).toContain("has no 'tools' port")
  })
  test('AI Agent exposes five independent Tool slots while preserving the legacy Tools handle', () => {
    expect(portsFor('ai_agent').filter(port => port.accepts === 'tool').map(port => port.handle)).toEqual(['tool-1', 'tool-2', 'tool-3', 'tool-4', 'tool-5'])
    expect(attachmentPortFor('ai_agent', 'tools')?.max).toBe(TOOL_MAX_PER_STEP)
    expect(isPortHandle('tools')).toBe(true)
    expect(isPortHandle('tool-3')).toBe(true)
    expect(ATTACHMENT_PORTS.ai_agent.filter(port => port.accepts === 'tool')).toHaveLength(TOOL_MAX_PER_STEP)
  })
  test('new Tool slots and old saved Tools edges share one five-Tool limit', () => {
    const mixed = def(Array.from({ length: 6 }, (_, i) => ({ credentialId: `c${i}` })))
    mixed.edges[1].targetHandle = 'tools'
    mixed.edges[2].targetHandle = 'tool-1'
    mixed.edges[3].targetHandle = 'tool-2'
    mixed.edges[4].targetHandle = 'tool-3'
    mixed.edges[5].targetHandle = 'tool-4'
    mixed.edges[6].targetHandle = 'tool-5'
    expect(readAttachments(mixed).issues.join('|')).toContain('accepts at most 5 Tools')
    // Exactly five Tools: drop the sixth Tool node along with its edge, so nothing is left unattached.
    const five = { nodes: mixed.nodes.filter(item => item.id !== 't5'), edges: mixed.edges.slice(0, 6), variables: mixed.variables }
    expect(readAttachments(five).issues).toEqual([])
    expect(foldAttachments(five).nodes.find(item => item.id === 'ai')?.data.toolBindings).toHaveLength(5)
    expect(validateAttachmentConnection({ source: 't5', target: 'ai', sourceHandle: 'attach', targetHandle: 'tool-5' }, mixed)).toContain('accepts at most 5 Tools')
  })
  test('the canvas list of integrations matches what the server can read and propose', () => {
    expect([...TOOL_INTEGRATIONS].sort()).toEqual([...new Set([...Object.keys(SAFE_AGENT_READ_OPERATIONS), ...Object.keys(SAFE_AGENT_PROPOSAL_OPERATIONS)])].sort())
    for (const integration of Object.keys(SAFE_AGENT_PROPOSAL_OPERATIONS)) expect(TOOL_INTEGRATIONS).toContain(integration)
  })
  test('layout lines several Tools up side by side, right of the Chat Model and Memory spots', () => {
    const d = def([GH, { credentialId: 'cred-notion' }, { credentialId: 'cred-sheets' }])
    const laid = autoLayoutWorkflow(d)
    const xs = ['t0', 't1', 't2'].map(id => laid.nodes.find(n => n.id === id)!.position.x)
    expect(xs[1] - xs[0]).toBeGreaterThanOrEqual(110); expect(xs[2] - xs[1]).toBeGreaterThanOrEqual(110)
    expect(new Set(['t0', 't1', 't2'].map(id => laid.nodes.find(n => n.id === id)!.position.y)).size).toBe(1)
  })
  test('legacy Tools handles stay in the Tool group when auto-layout orders multi-port attachments', () => {
    const d = def([GH, { credentialId: 'cred-notion' }, { credentialId: 'cred-sheets' }])
    d.edges.find(item => item.source === 't0')!.targetHandle = 'tool-5'
    d.edges.find(item => item.source === 't1')!.targetHandle = 'tools'
    d.edges.find(item => item.source === 't2')!.targetHandle = 'tool-1'
    const laid = autoLayoutWorkflow(d)
    const x = (id: string) => laid.nodes.find(item => item.id === id)!.position.x
    expect(x('t0')).toBeGreaterThan(x('t1'))
    expect(x('t2')).toBeGreaterThan(x('t1'))
    expect(laid.nodes.find(item => item.id === 't0')!.position.y).toBe(laid.nodes.find(item => item.id === 't1')!.position.y)
  })
})

describe('what the save-time check says', () => {
  const baseDef = (tools: Array<Record<string, unknown>>, model: Record<string, unknown> | null) => {
    const d = def(tools)
    if (model) { d.nodes.push(node('cm', 'chat_model', model)); d.edges.push(edge('pm', 'cm', 'ai', { sourceHandle: 'attach', targetHandle: 'model' })) }
    return d
  }
  test('a Tool without a credential is an error that names it', () => {
    expect(validateWorkflowDAG(baseDef([{ label: 'My GitHub', credentialId: '' }], null)).errors.join('|')).toContain("Tool 'My GitHub' needs a credential")
    expect(validateWorkflowDAG(baseDef([GH], null)).errors.join('|')).not.toContain('needs a credential')
  })
  test('Tools on a model that cannot use them are flagged', () => {
    expect(validateWorkflowDAG(baseDef([GH], { provider: 'gemini', model: 'gemini-3.5-flash-lite' })).errors.join('|')).toContain('work with OpenAI and Anthropic')
    expect(validateWorkflowDAG(baseDef([GH], { provider: 'anthropic', model: 'claude-sonnet-5-5' })).errors.join('|')).not.toContain('work with OpenAI and Anthropic')
  })
})

describe('the budget', () => {
  test('a step with Tools reserves for every round of the loop, and a step without does not', () => {
    const data = { userMessage: 'hi', maxTokens: 500 }
    const single = estimateWorkflowAiNodeBudget('ai_agent', data, {})
    const looped = estimateWorkflowAiNodeBudget('ai_agent', { ...data, toolBindings: [{ credentialId: 'c', proposals: false }] }, {})
    expect(looped).toBeGreaterThanOrEqual(single * 5)
    const twoRounds = estimateWorkflowAiNodeBudget('ai_agent', { ...data, maxIterations: 2, toolBindings: [{ credentialId: 'c', proposals: false }] }, {})
    expect(twoRounds).toBeLessThan(looped)
    expect(estimateWorkflowAiNodeBudget('ai_agent', { ...data, maxIterations: 999, toolBindings: [{ credentialId: 'c', proposals: false }] }, {})).toBe(estimateWorkflowAiNodeBudget('ai_agent', { ...data, maxIterations: 10, toolBindings: [{ credentialId: 'c', proposals: false }] }, {}))
  })

  test('agent identity and operating profile are included in the workflow AI token reservation', () => {
    const base = estimateWorkflowAiNodeBudget('ai_agent', { userMessage: 'review this request', maxTokens: 500 }, {})
    const profiled = estimateWorkflowAiNodeBudget('ai_agent', {
      userMessage: 'review this request',
      maxTokens: 500,
      agentRole: 'Operations analyst',
      agentObjective: 'Review incoming requests and recommend the correct next action.',
      agentGuidelines: 'Verify evidence, follow approved procedures, and never invent missing facts.',
      agentSuccessCriteria: 'Return a recommendation with evidence and unresolved questions.',
    }, {})
    expect(profiled).toBeGreaterThan(base)
  })

  test('agent success criteria require evidence-based completion verification and reserve its prompt cost', () => {
    const criteria = 'Confirm the customer record was updated and the confirmation was returned.'
    const prompt = buildAgentVerificationPrompt(criteria)
    expect(prompt).toContain('required acceptance checks')
    expect(prompt).toContain('observable evidence')
    expect(prompt).toContain('approval proposal as proof of completion')
    expect(prompt).toContain('Never fabricate evidence')
    expect(buildAgentVerificationPrompt('   ')).toBe('')
    const base = estimateWorkflowAiNodeBudget('ai_agent', { userMessage: 'complete the task', maxTokens: 500 }, {})
    const verified = estimateWorkflowAiNodeBudget('ai_agent', { userMessage: 'complete the task', maxTokens: 500, agentSuccessCriteria: criteria }, {})
    expect(verified).toBeGreaterThan(base)
    const executor = readFileSync('src/services/node-executors/ai.ts', 'utf8')
    expect(executor).toContain('buildAgentVerificationPrompt(successCriteria)')
    const promptOrder = executor.indexOf('const agentSystemPrompt = [baseInstructions, trainingPrompt, skillsPrompt, profileSections, verificationPrompt]')
    expect(promptOrder).toBeGreaterThan(-1)
  })

  test('agent profile fields are wired from the canvas inspector into workflow execution', () => {
    const panel = readFileSync('src/components/canvas/property-panel.tsx', 'utf8')
    const executor = readFileSync('src/services/node-executors/ai.ts', 'utf8')
    for (const field of ['agentRole', 'agentObjective', 'agentGuidelines', 'agentSuccessCriteria']) {
      expect(panel).toContain(field)
      expect(executor).toContain(field)
    }
    expect(executor).toContain('const agentSystemPrompt')
    expect(executor).toContain('systemPrompt = [String(systemPrompt), recall.systemNote]')
  })

  test('agent training examples are bounded, validated and applied as reference prompt guidance', () => {
    const examples = [
      { input: '  Refund request  ', expectedOutput: '  Ask for the order ID first.  ' },
      { input: 'incomplete example', expectedOutput: '' },
      null,
      ...Array.from({ length: 7 }, (_, index) => ({ input: `input ${index}`, expectedOutput: `output ${index}` })),
    ]
    const normalized = readAgentTrainingExamples(examples)
    expect(normalized).toHaveLength(5)
    expect(normalized[0]).toEqual({ input: 'Refund request', expectedOutput: 'Ask for the order ID first.' })
    const bounded = readAgentTrainingExamples([{ input: 'i'.repeat(2000), expectedOutput: 'o'.repeat(2000) }])
    expect(bounded[0].input).toHaveLength(1600)
    expect(bounded[0].expectedOutput).toHaveLength(1800)
    expect(buildAgentTrainingPrompt(examples)).toContain('TRAINING EXAMPLES')
    expect(buildAgentTrainingPrompt([{ input: 'x', expectedOutput: '' }])).toBe('')
  })

  test('agent training examples increase the reserved prompt budget and are wired through inspector and executor', () => {
    const base = estimateWorkflowAiNodeBudget('ai_agent', { userMessage: 'classify this request', maxTokens: 500 }, {})
    const trained = estimateWorkflowAiNodeBudget('ai_agent', {
      userMessage: 'classify this request',
      maxTokens: 500,
      agentTrainingExamples: [{ input: 'Customer asks for a refund', expectedOutput: 'Check order status before advising next steps.' }],
    }, {})
    expect(trained).toBeGreaterThan(base)
    const knowledgeLinked = estimateWorkflowAiNodeBudget('ai_agent', {
      userMessage: 'classify this request',
      knowledgeBaseId: 'kb-existing',
      agentTrainingExamples: [{ input: 'Customer asks for a refund', expectedOutput: 'Check order status before advising next steps.' }],
    }, {})
    const knowledgeLinkedBase = estimateWorkflowAiNodeBudget('ai_agent', { userMessage: 'classify this request', knowledgeBaseId: 'kb-existing' }, {})
    expect(knowledgeLinked).toBeGreaterThan(knowledgeLinkedBase)
    const panel = readFileSync('src/components/canvas/property-panel.tsx', 'utf8')
    const executor = readFileSync('src/services/node-executors/ai.ts', 'utf8')
    expect(panel).toContain('data-testid="agent-training-examples"')
    expect(panel).toContain('agentTrainingExamples')
    expect(executor).toContain('buildAgentTrainingPrompt(node.data.agentTrainingExamples)')
  })
})

describe('running a step with Tools (real executor, real loop, stubbed model)', () => {
  const tables: Tables = {}
  const rpcCalls: Array<{ name: string; args: Row }> = []
  // A small in-memory database that really applies eq and in filters, so role and credential checks mean something.
  const from = (table: string) => {
    const filters: Array<[string, unknown]> = []
    const ins: Array<[string, unknown[]]> = []
    let op: 'select' | 'insert' | 'update' = 'select'
    let payload: Row = {}
    let returning = false
    const rows = () => tables[table] ?? (tables[table] = [])
    const run = (mode: 'many' | 'maybe' | 'single') => {
      const list = rows()
      if (op === 'insert') { const row = { id: crypto.randomUUID(), ...payload }; list.push(row); return Promise.resolve({ data: returning ? (mode === 'many' ? [{ ...row }] : { ...row }) : null, error: null }) }
      const hit = list.filter(row => filters.every(([k, v]) => row[k] === v) && ins.every(([k, values]) => values.includes(row[k])))
      if (op === 'update') { for (const row of hit) Object.assign(row, payload); return Promise.resolve({ data: null, error: null }) }
      if (mode === 'many') return Promise.resolve({ data: hit.map(row => ({ ...row })), error: null })
      if (!hit[0]) return Promise.resolve(mode === 'single' ? { data: null, error: { code: 'PGRST116', message: 'no rows' } } : { data: null, error: null })
      return Promise.resolve({ data: { ...hit[0] }, error: null })
    }
    const builder: any = {
      select() { if (op === 'insert') returning = true; return builder }, order() { return builder }, limit() { return builder },
      eq(k: string, v: unknown) { filters.push([k, v]); return builder },
      in(k: string, v: unknown[]) { ins.push([k, v]); return builder },
      insert(row: Row) { op = 'insert'; payload = row; return builder },
      update(row: Row) { op = 'update'; payload = row; return builder },
      maybeSingle() { return run('maybe') }, single() { return run('single') },
      then(resolve: (v: unknown) => unknown, reject?: (r: unknown) => unknown) { return run('many').then(resolve, reject) },
    }
    return builder
  }
  const rpc = (name: string, args: Row) => {
    rpcCalls.push({ name, args })
    if (name === 'create_agent_action_proposal') return Promise.resolve({ data: { id: 'prop-1' }, error: null })
    return Promise.resolve({ data: null, error: null })
  }
  const original = { from: (supabaseAdmin as any).from, rpc: (supabaseAdmin as any).rpc, fetch: globalThis.fetch }
  let script: Array<Record<string, unknown>> = []
  let requests: Array<Record<string, any>> = []
  let afterCall: Array<() => void> = []
  const toolTurn = (name: string, args: Record<string, unknown>) => ({ id: 'c', choices: [{ message: { content: 'thinking', tool_calls: [{ id: `t${Math.random().toString(36).slice(2)}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] }, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } })
  const answerTurn = (text: string) => ({ id: 'c', choices: [{ message: { content: text }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } })
  const toolNames = (request: Record<string, any>) => ((request.tools ?? []) as Array<{ function: { name: string } }>).map(tool => tool.function.name)
  const ghRead = () => toolNames(requests[0]).find(name => name.startsWith('read_github_list_prs'))!
  const ghPropose = () => toolNames(requests[0]).find(name => name.startsWith('propose_action_github'))

  beforeAll(() => {
    ;(supabaseAdmin as any).from = from
    ;(supabaseAdmin as any).rpc = rpc
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (!isProviderApiPath(input, '/v1/chat/completions')) return original.fetch(input, init)
      requests.push(JSON.parse(String(init?.body)))
      const next = script.shift() ?? answerTurn('done')
      const hook = afterCall.shift(); if (hook) hook()
      return new Response(JSON.stringify(next), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as typeof fetch
  })
  afterAll(() => { (supabaseAdmin as any).from = original.from; (supabaseAdmin as any).rpc = original.rpc; globalThis.fetch = original.fetch })
  beforeEach(() => {
    for (const key of Object.keys(tables)) delete tables[key]
    Object.assign(tables, {
      projects: [{ id: 'proj-a', org_id: 'org-a' }],
      credentials: [{ id: 'cred-gh', project_id: 'proj-a', integration_id: 'github', name: 'gh', is_valid: true }, { id: 'cred-notion', project_id: 'proj-a', integration_id: 'notion', name: 'n', is_valid: true }],
      executions: [{ id: 'ex-1', workflow_id: 'wf-1' }],
      workflows: [{ id: 'wf-1', project_id: 'proj-a', version: 3 }],
      workflow_versions: [{ workflow_id: 'wf-1', version: 3, created_by: 'u-admin' }],
      organization_members: [{ org_id: 'org-a', user_id: 'u-admin', status: 'active', role: 'admin' }],
      ai_agent_settings: [], ai_model_policies: [], agent_runs: [], agent_tool_actions: [], ai_budget_reservations: [],
    })
    script = []; requests = []; afterCall = []; rpcCalls.length = 0
  })

  const step = (tools: Array<Record<string, unknown>> = [GH], ai: Record<string, unknown> = {}) => foldAttachments(def(tools, ai)).nodes.find(n => n.id === 'ai')!
  const run = (data = step(), orgId: string | null = 'org-a', projectId: string | null = 'proj-a') =>
    executeNode(data, { triggerData: {} }, { api_key: 'sk-test', __integrationId: 'openai', __authType: 'api_key' }, undefined, undefined, 'ex-1', 'nx-1', orgId ?? undefined, projectId ?? undefined)

  test('the model is lent the read tool, calls it, and answers; the run is recorded under the person who saved the workflow', async () => {
    // The first request reveals the tool name, so the stub answers it with a call to that tool; the second request gets the final answer.
    let first = true
    const originalFetch = globalThis.fetch
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (isProviderApiPath(input, '/v1/chat/completions') && first) {
        first = false
        const body = JSON.parse(String(init?.body)); requests.push(body)
        const name = toolNames(body).find(n => n.startsWith('read_github_list_prs'))!
        return new Response(JSON.stringify(toolTurn(name, { owner: 'acme', repo: 'site' })), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      if (isProviderApiPath(input, '/v1/chat/completions')) {
        requests.push(JSON.parse(String(init?.body)))
        return new Response(JSON.stringify(answerTurn('Two pull requests are open.')), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      return originalFetch(input, init)
    }) as typeof fetch
    const result = await run()
    globalThis.fetch = originalFetch
    expect(result.error).toBeUndefined()
    expect(result.output.response).toBe('Two pull requests are open.')
    expect(requests.length).toBe(2)
    expect(toolNames(requests[0]).some(n => n.startsWith('read_github_list_prs'))).toBe(true)
    expect(requests[0].messages[0].content).toContain('helpful assistant')
    expect(result.output.toolsUsed).toHaveLength(1)
    expect(tables.agent_runs).toHaveLength(1)
    expect(tables.agent_runs[0]).toMatchObject({ org_id: 'org-a', user_id: 'u-admin', project_id: 'proj-a', status: 'completed', enabled_tool_count: 1 })
    expect(result.output.agentRunId).toBe(tables.agent_runs[0].id)
    expect(tables.agent_tool_actions).toHaveLength(1)
    expect(tables.agent_tool_actions[0]).toMatchObject({ run_id: tables.agent_runs[0].id, user_id: 'u-admin', org_id: 'org-a', integration_id: 'github' })
    expect((result.output.usage as Record<string, unknown>).totalTokens).toBeGreaterThan(0)
  })

  test('the loop never settles the budget itself: the engine settles the step once', async () => {
    script = [answerTurn('ok')]
    await run()
    expect(rpcCalls.filter(call => /budget|finalize|reserve|settlement|ai_run/.test(call.name))).toEqual([])
  })

  describe('who the tools act as', () => {
    const refused = async (code: string) => {
      script = [answerTurn('must not run')]
      const result = await run()
      expect(result.error?.code).toBe(code); expect(result.error?.retryable).toBe(false)
      expect(requests).toHaveLength(0); expect(tables.agent_runs).toHaveLength(0); expect(tables.agent_tool_actions).toHaveLength(0)
    }
    test('nobody recorded as the saver: refused', async () => { tables.workflow_versions[0].created_by = null; await refused('TOOLS_ACTOR_REQUIRED') })
    test('the saver is only a member: refused', async () => { tables.organization_members[0].role = 'member'; await refused('TOOLS_ACTOR_NOT_ADMIN') })
    test('the saver was removed or deactivated: refused', async () => { tables.organization_members[0].status = 'removed'; await refused('TOOLS_ACTOR_NOT_ADMIN') })
    test('the saver is an admin of a different organization: refused', async () => { tables.organization_members[0].org_id = 'org-b'; await refused('TOOLS_ACTOR_NOT_ADMIN') })
    test('a newer save by a member takes the tools away rather than borrowing the earlier admin', async () => {
      tables.workflows[0].version = 4; tables.workflow_versions.push({ workflow_id: 'wf-1', version: 4, created_by: 'u-member' }); tables.organization_members.push({ org_id: 'org-a', user_id: 'u-member', status: 'active', role: 'member' })
      await refused('TOOLS_ACTOR_NOT_ADMIN')
    })
    test('a workflow of another project cannot be used to reach this project\'s credentials', async () => { tables.workflows[0].project_id = 'proj-other'; await refused('TOOLS_ACTOR_REQUIRED') })
    test('an owner is accepted', async () => {
      tables.organization_members[0].role = 'owner'; script = [answerTurn('fine')]
      expect((await run()).error).toBeUndefined()
    })
  })

  describe('organization tool policy', () => {
    test('an integration the policy does not allow: refused before anything runs', async () => {
      tables.ai_agent_settings.push({ org_id: 'org-a', tool_allowed_integrations: ['notion'] })
      const result = await run()
      expect(result.error?.code).toBe('AGENT_POLICY_INTEGRATION_DENIED'); expect(requests).toHaveLength(0); expect(tables.agent_runs).toHaveLength(0)
    })
    test('an unreadable policy refuses the step, retryable because nothing ran', async () => {
      tables.ai_agent_settings.push({ org_id: 'org-a', tool_allowed_integrations: ['github'] })
      const real = (supabaseAdmin as any).from
      ;(supabaseAdmin as any).from = (table: string) => { if (table === 'ai_agent_settings') { const b: any = { select() { return b }, eq() { return b }, maybeSingle() { return Promise.resolve({ data: null, error: { message: 'down' } }) } }; return b } return real(table) }
      const result = await run()
      ;(supabaseAdmin as any).from = real
      expect(result.error?.code).toBe('TOOLS_UNAVAILABLE'); expect(result.error?.retryable).toBe(true); expect(requests).toHaveLength(0)
    })
    test('a resource limit refuses a read of another repository and leaves no audit row', async () => {
      tables.ai_agent_settings.push({ org_id: 'org-a', tool_allowed_resources: { github: ['acme/site'] } })
      script = []
      const originalFetch = globalThis.fetch
      let n = 0
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        if (!isProviderApiPath(input, '/v1/chat/completions')) return originalFetch(input, init)
        const body = JSON.parse(String(init?.body)); requests.push(body)
        n += 1
        const reply = n === 1 ? toolTurn(toolNames(body).find(name => name.startsWith('read_github'))!, { owner: 'acme', repo: 'other' }) : answerTurn('could not read it')
        return new Response(JSON.stringify(reply), { status: 200, headers: { 'content-type': 'application/json' } })
      }) as typeof fetch
      const result = await run()
      globalThis.fetch = originalFetch
      expect(result.error).toBeUndefined()
      expect(JSON.stringify(requests[1].messages)).toContain('does not allow agents to use this resource')
      expect(tables.agent_tool_actions).toHaveLength(0)
    })
    test('the call cap is shared and enforced: the second call is refused, the run goes on', async () => {
      tables.ai_agent_settings.push({ org_id: 'org-a', tool_max_calls: 1 })
      const originalFetch = globalThis.fetch
      let n = 0
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        if (!isProviderApiPath(input, '/v1/chat/completions')) return originalFetch(input, init)
        const body = JSON.parse(String(init?.body)); requests.push(body); n += 1
        const name = toolNames(body).find(item => item.startsWith('read_github'))!
        const reply = n <= 2 ? toolTurn(name, { owner: 'acme', repo: 'site' }) : answerTurn('done')
        return new Response(JSON.stringify(reply), { status: 200, headers: { 'content-type': 'application/json' } })
      }) as typeof fetch
      const result = await run()
      globalThis.fetch = originalFetch
      expect(result.error).toBeUndefined()
      expect(JSON.stringify(requests[2].messages)).toContain('The tool call limit for this run was reached')
      expect(tables.agent_tool_actions).toHaveLength(1)
    })
    test('the policy iteration cap shortens the loop, and a loop that hits it fails without a retry', async () => {
      tables.ai_agent_settings.push({ org_id: 'org-a', tool_max_iterations: 2 })
      const originalFetch = globalThis.fetch
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        if (!isProviderApiPath(input, '/v1/chat/completions')) return originalFetch(input, init)
        const body = JSON.parse(String(init?.body)); requests.push(body)
        return new Response(JSON.stringify(toolTurn(toolNames(body).find(item => item.startsWith('read_github'))!, { owner: 'acme', repo: 'site' })), { status: 200, headers: { 'content-type': 'application/json' } })
      }) as typeof fetch
      const result = await run(step([GH], { maxIterations: 10 }))
      globalThis.fetch = originalFetch
      expect(requests.length).toBeLessThanOrEqual(2)
      expect(result.error?.code).toBe('EXECUTION_LIMIT_REACHED'); expect(result.error?.retryable).toBe(false)
      expect(tables.agent_runs[0]).toMatchObject({ status: 'failed', error_code: 'EXECUTION_LIMIT_REACHED' })
    })
  })

  describe('writes are only ever proposals', () => {
    const proposeStep = (extra: Record<string, unknown> = {}) => step([{ ...GH, proposals: true, ...extra }])
    const withModel = (reply: (body: Record<string, any>, n: number) => Record<string, unknown>) => {
      const originalFetch = globalThis.fetch
      let n = 0
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        if (!isProviderApiPath(input, '/v1/chat/completions')) return originalFetch(input, init)
        const body = JSON.parse(String(init?.body)); requests.push(body); n += 1
        return new Response(JSON.stringify(reply(body, n)), { status: 200, headers: { 'content-type': 'application/json' } })
      }) as typeof fetch
      return () => { globalThis.fetch = originalFetch }
    }
    test('without "allow change requests" the model has no way to ask for a change', async () => {
      script = [answerTurn('ok')]; await run(step([GH]))
      expect(ghPropose()).toBeUndefined()
    })
    test('with it on, the model gets a propose-only tool; asking creates a proposal for review under the saver, and nothing is sent to GitHub', async () => {
      const github: string[] = []
      const restore = withModel((body, n) => n === 1 ? toolTurn(toolNames(body).find(name => name.startsWith('propose_action_github'))!, { operation: 'create_issue', title: 'Fix typo', summary: 'Found a typo', arguments: { owner: 'acme', repo: 'site', title: 'Fix typo' } }) : answerTurn('Requested.'))
      const seen = globalThis.fetch
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => { if (String(input).includes('github')) github.push(String(input)); return seen(input, init) }) as typeof fetch
      const result = await run(proposeStep())
      restore()
      expect(result.error).toBeUndefined()
      expect(result.output.proposalsCreated).toBe(1)
      const create = rpcCalls.filter(call => call.name === 'create_agent_action_proposal')
      expect(create).toHaveLength(1)
      expect(create[0].args).toMatchObject({ p_org_id: 'org-a', p_project_id: 'proj-a', p_requested_by: 'u-admin', p_integration_id: 'github', p_credential_id: 'cred-gh', p_operation: 'create_issue' })
      expect(github).toEqual([])
    })
    test('an organization policy that turns proposals off removes the propose tool even when the Tool allows it', async () => {
      tables.ai_agent_settings.push({ org_id: 'org-a', tool_proposals_enabled: false })
      script = [answerTurn('ok')]; await run(proposeStep())
      expect(ghPropose()).toBeUndefined()
      expect(ghRead()).toBeDefined()
    })
    test('the propose tool refuses an operation outside the reviewed list', async () => {
      const restore = withModel((body, n) => n === 1 ? toolTurn(toolNames(body).find(name => name.startsWith('propose_action_github'))!, { operation: 'delete_repo', title: 't', summary: 's', arguments: { owner: 'acme', repo: 'site' } }) : answerTurn('could not'))
      await run(proposeStep()); restore()
      expect(rpcCalls.filter(call => call.name === 'create_agent_action_proposal')).toHaveLength(0)
    })
  })

  describe('everything else a step must still respect', () => {
    test('the model policy is re-read before each later model request, so a change mid-loop stops the step', async () => {
      tables.ai_model_policies.push({ org_id: 'org-a', allowed_models: null, fallback_enabled: false, fallback_models: [], max_cost_per_request_microusd: null, allowed_embedding_models: null })
      const originalFetch = globalThis.fetch
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        if (!isProviderApiPath(input, '/v1/chat/completions')) return originalFetch(input, init)
        const body = JSON.parse(String(init?.body)); requests.push(body)
        tables.ai_model_policies[0] = { ...tables.ai_model_policies[0], allowed_models: ['openai:gpt-4o'] }
        return new Response(JSON.stringify(toolTurn(toolNames(body).find(item => item.startsWith('read_github'))!, { owner: 'acme', repo: 'site' })), { status: 200, headers: { 'content-type': 'application/json' } })
      }) as typeof fetch
      const result = await run()
      globalThis.fetch = originalFetch
      expect(requests).toHaveLength(1)
      expect(result.error?.code).toBe('AI_MODEL_NOT_ALLOWED'); expect(result.error?.message).toContain('stopped before its next model call')
    })
    test('models that cannot run tools are refused at run time too', async () => {
      const result = await run(step([GH], { provider: 'gemini', model: 'gemini-3.5-flash-lite' }))
      expect(result.error?.code).toBe('TOOLS_PROVIDER_UNSUPPORTED'); expect(requests).toHaveLength(0); expect(tables.agent_runs).toHaveLength(0)
    })
    test('without organization or project context the step is refused', async () => {
      expect((await run(step(), null)).error?.code).toBe('TOOLS_CONTEXT_REQUIRED')
      expect((await run(step(), 'org-a', null)).error?.code).toBe('TOOLS_CONTEXT_REQUIRED')
      expect(requests).toHaveLength(0)
    })
    test('a credential that is not in this project, or not valid, is refused and nothing runs', async () => {
      tables.credentials[0].is_valid = false
      const result = await run()
      expect(result.error?.code).toBe('TOOLS_SCOPE_INVALID'); expect(requests).toHaveLength(0); expect(tables.agent_runs).toHaveLength(0)
    })
    test('a credential whose app has no readable tools is refused with a clear reason', async () => {
      tables.credentials.push({ id: 'cred-slack', project_id: 'proj-a', integration_id: 'slack', name: 's', is_valid: true })
      const result = await run(step([{ credentialId: 'cred-slack' }]))
      expect(result.error?.code).toBe('TOOLS_NOT_CONFIGURED'); expect(requests).toHaveLength(0)
    })
    test('a step with no Tools is a single model call: no run record, no tools offered', async () => {
      script = [answerTurn('plain')]
      const result = await run(step([]))
      expect(result.error).toBeUndefined(); expect(requests).toHaveLength(1); expect(requests[0].tools).toBeUndefined(); expect(tables.agent_runs).toHaveLength(0)
    })
    test('a Memory plugged in as well still reaches the model, and the answer records both', async () => {
      tables.ai_agent_settings.push({ org_id: 'org-a', memory_enabled: true })
      tables.agent_memories = [{ id: 'n1', org_id: 'org-a', scope_kind: 'org', project_id: null, user_id: null, kind: 'fact', content: 'pull requests need two reviewers', source: 'user', created_by: 'x', source_run_id: null, status: 'active', created_at: '2026-11-01T00:00:00.000Z', expires_at: null, approved_by: null, approved_at: null, supersedes_id: null, superseded_by_id: null, deleted_at: null, deleted_by: null }]
      const d = def([GH]); d.nodes.push(node('mem', 'memory', { scopes: 'org', limit: 3 })); d.edges.push(edge('pm', 'mem', 'ai', { sourceHandle: 'attach', targetHandle: 'memory' }))
      script = [answerTurn('ok')]
      const result = await run(foldAttachments(d).nodes.find(n => n.id === 'ai')!)
      expect(result.error).toBeUndefined()
      expect(JSON.stringify(requests[0].messages)).toContain('pull requests need two reviewers')
      expect(result.output.memoryIds).toEqual(['n1'])
      expect(toolNames(requests[0]).length).toBeGreaterThan(0)
    })
  })
})

describe('wiring', () => {
  const read = (path: string) => readFileSync(path, 'utf8')
  test('the executor runs the Tool loop before any single model call', () => {
    const code = read('src/services/node-executors/ai.ts')
    const start = code.indexOf("type: 'ai_agent'")
    expect(code.indexOf('runWorkflowToolLoop(', start)).toBeGreaterThan(start)
    expect(code.indexOf('runWorkflowToolLoop(', start)).toBeLessThan(code.indexOf('await safeFetch(url', start))
  })
  test('the loop service reuses the broker and policy and never calls a provider integration or writes a proposal itself', () => {
    const code = read('src/services/workflow-tools.ts')
    expect(code).toContain('buildReadOnlyAgentTools'); expect(code).toContain('buildAgentActionProposalTools'); expect(code).toContain('loadAgentToolPolicy'); expect(code).toContain('limitToolCalls')
    expect(code).toContain('assertModelStillAllowed'); expect(code).toContain('tokenCeiling')
    expect(code).not.toContain('executeIntegrationOperation'); expect(code).not.toContain('create_agent_action_proposal')
    expect(code).toContain('budgetReserved: false')
  })

  test('the canvas completion review displays only recorded tool names and outcomes, never tool arguments', () => {
    const review = read('src/components/canvas/node-last-run.tsx')
    expect(review).toContain("Array.isArray(record.output?.toolsUsed)")
    expect(review).toContain("typeof action.tool === 'string'")
    expect(review).toContain("action.ok === true")
    expect(review).toContain('data-testid="agent-tool-action-summary"')
    expect(review).toContain('record.output.toolsUsed.length > toolActions.length')
    expect(review).toContain('record.output?.proposalsCreated')
    expect(review).not.toContain('action.arguments')
    expect(review).not.toContain('action.input')
  })
  test('the canvas can save a reviewed successful agent run as an explicit workflow-scoped training example', () => {
    const review = read('src/components/canvas/node-last-run.tsx')
    expect(review).toContain('record.input')
    expect(review).toContain('recordedInput.userMessage ?? recordedInput.prompt')
    expect(review).toContain("record.status === 'success'")
    expect(review).toContain('Use this run as a training example')
    expect(review).toContain('data-testid="agent-training-example-input"')
    expect(review).toContain('data-testid="agent-training-example-output"')
    expect(review).toContain('data-testid="agent-confirm-training-example"')
    expect(review).toContain('updateNodeData(nodeId, { agentTrainingExamples: next })')
    expect(review).toContain('AGENT_TRAINING_MAX_EXAMPLES')
    expect(review).toContain('Nothing is learned automatically')
    expect(read('src/services/execution-engine.ts')).toContain("encodeSensitiveField('node_executions', 'input', resolvedNode.data)")
  })
  test('the canvas creates reusable skills only from an explicit user-authored procedure', () => {
    const review = read('src/components/canvas/node-last-run.tsx')
    expect(review).toContain("record.status === 'success' && response && agentNode")
    expect(review).toContain('Turn this run into a reusable skill')
    expect(review).toContain('Author and review the procedure')
    expect(review).toContain('data-testid="agent-skill-draft-instructions"')
    expect(review).toContain('data-testid="agent-confirm-reusable-skill"')
    expect(review).toContain("api.post<{ id: string; name: string }>('/api/v1/ai/skills'")
    expect(review).toContain("updateNodeData(nodeId, { agentSkillIds: [...attachedSkillIds, response.data.id] })")
    expect(review).toContain('AGENT_SKILL_MAX_PER_AGENT')
    expect(review).toContain('Skill instructions cannot grant tools or bypass approvals')
    expect(review).toContain('organization-wide reusable skill')
  })
  test('the canvas offers the node and its settings', () => {
    expect(read('src/components/canvas/custom-nodes.tsx')).toContain('tool: ToolNode')
    expect(read('src/components/canvas/property-panel.tsx')).toContain('tool: ToolFields')
    expect(read('src/lib/node-config.ts')).toContain("type: 'tool', editor: 'tool'")
  })
})
