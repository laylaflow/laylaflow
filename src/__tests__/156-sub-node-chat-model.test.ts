import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import type { WorkflowDefinition, WorkflowEdge, WorkflowNode } from '@/lib/types'
import { foldAttachments, readAttachments, validateAttachmentConnection } from '@/lib/sub-nodes'
import { validateCanvasConnection } from '@/lib/canvas-graph'
import { validateWorkflowDAG } from '@/services/dag-validator'
import { executeNode } from '@/services/execution-engine'
import { isProviderApiPath, mockProviderDns } from './provider-test-dns'

mockProviderDns()

// A Chat Model sub-node plugs into the bottom of an AI step. It is never run as a step: its values are folded into
// the step before the engine or the validators look at the workflow.

const node = (id: string, type: string, data: Record<string, unknown> = {}): WorkflowNode => ({ id, type: type as WorkflowNode['type'], position: { x: 0, y: 0 }, data })
const edge = (id: string, source: string, target: string, extra: Partial<WorkflowEdge> = {}): WorkflowEdge => ({ id, source, target, ...extra })
const plug = (id: string, source: string, target: string) => edge(id, source, target, { sourceHandle: 'attach', targetHandle: 'model' })

const base = (): WorkflowDefinition => ({
  nodes: [
    node('hook', 'webhook_trigger', { path: 'x', method: 'POST' }),
    node('ai', 'ai_agent', { provider: 'openai', model: 'gpt-4o-mini', userMessage: 'hi', temperature: 0.2 }),
    node('cm', 'chat_model', { provider: 'anthropic', model: 'claude-sonnet-5-5', credentialId: 'cred-1', maxTokens: 500, label: 'Claude' }),
  ],
  edges: [edge('e1', 'hook', 'ai'), plug('e2', 'cm', 'ai')],
  variables: [],
})

describe('folding a sub-node into its step', () => {
  test('the step takes the sub-node\'s model values, the sub-node and its plug-in connection disappear', () => {
    const folded = foldAttachments(base())
    expect(folded.nodes.map(n => n.id)).toEqual(['hook', 'ai'])
    expect(folded.edges.map(e => e.id)).toEqual(['e1'])
    expect(folded.nodes[1].data).toMatchObject({ provider: 'anthropic', model: 'claude-sonnet-5-5', credentialId: 'cred-1', maxTokens: 500, userMessage: 'hi', temperature: 0.2 })
  })
  test('blank or missing sub-node fields leave what the step already had', () => {
    const def = base(); def.nodes[2].data = { provider: 'gemini', model: '', temperature: null }
    expect(foldAttachments(def).nodes[1].data).toMatchObject({ provider: 'gemini', model: 'gpt-4o-mini', temperature: 0.2 })
  })
  test('fields a Chat Model has no business setting are ignored', () => {
    const def = base(); def.nodes[2].data = { model: 'gpt-4o', userMessage: 'injected', systemPrompt: 'injected', tools: ['x'] }
    const data = foldAttachments(def).nodes[1].data
    expect(data.userMessage).toBe('hi'); expect(data.systemPrompt).toBeUndefined(); expect(data.tools).toBeUndefined(); expect(data.model).toBe('gpt-4o')
  })
  test('the input is not changed, and a workflow without sub-nodes is returned as is', () => {
    const def = base(); const before = JSON.stringify(def)
    foldAttachments(def); expect(JSON.stringify(def)).toBe(before)
    const plain: WorkflowDefinition = { nodes: [node('a', 'webhook_trigger')], edges: [], variables: [] }
    expect(foldAttachments(plain)).toBe(plain)
  })
  test('a mistaken plug-in is never folded: a sub-node on the wrong port or the wrong step changes nothing', () => {
    const def = base(); def.edges = [edge('e1', 'hook', 'ai'), edge('e2', 'cm', 'ai', { sourceHandle: 'attach', targetHandle: 'memory' })]
    expect(foldAttachments(def).nodes.map(n => n.id)).toEqual(['hook', 'ai'])
    expect(foldAttachments(def).nodes[1].data.model).toBe('gpt-4o-mini')
  })
})

describe('what counts as a mistake', () => {
  const issues = (def: WorkflowDefinition) => readAttachments(def).issues.join(' | ')
  test('a clean plug-in has no issues', () => expect(readAttachments(base()).issues).toEqual([]))
  test('a sub-node that is not plugged in', () => {
    const def = base(); def.edges = [edge('e1', 'hook', 'ai')]
    expect(issues(def)).toContain('is not plugged into a step')
  })
  test('plugging into a step with no such port', () => {
    const def = base(); def.nodes.push(node('wh', 'webhook_trigger')); def.edges.push(plug('e3', 'cm', 'wh'))
    expect(issues(def)).toContain("has no 'model' port")
  })
  test('two models on one port, and one model on two steps', () => {
    const two = base(); two.nodes.push(node('cm2', 'chat_model', {})); two.edges.push(plug('e3', 'cm2', 'ai'))
    expect(issues(two)).toContain('accepts at most 1 Chat Model')
    const spread = base(); spread.nodes.push(node('ai2', 'ai_agent', {})); spread.edges.push(edge('e3', 'hook', 'ai2'), plug('e4', 'cm', 'ai2'))
    expect(issues(spread)).toContain('exactly one step')
  })
  test('something connecting into a sub-node, or an ordinary step into a plug-in port', () => {
    const into = base(); into.edges.push(edge('e3', 'hook', 'cm'))
    expect(issues(into)).toContain('cannot receive connections')
    const port = base(); port.edges.push(edge('e3', 'hook', 'ai', { targetHandle: 'model' }))
    expect(issues(port)).toContain('only a matching sub-node can plug in')
  })
})

describe('the validators', () => {
  test('a workflow with a plugged-in Chat Model is valid and the sub-node is not reported as unreachable or a dead end', () => {
    const result = validateWorkflowDAG(base())
    expect(result.errors).toEqual([])
    expect(result.warnings.join(' ')).not.toContain("'cm'")
  })
  test('an unplugged sub-node, even in a draft, is an error', () => {
    const def = base(); def.edges = [edge('e1', 'hook', 'ai')]
    expect(validateWorkflowDAG(def, { allowIncompleteConfig: true }).errors.join(' ')).toContain('is not plugged into a step')
  })
  test('an unsupported provider on the Chat Model is flagged', () => {
    const def = base(); def.nodes[2].data = { provider: 'skynet' }
    expect(validateWorkflowDAG(def).errors.join(' ')).toContain("unsupported provider 'skynet'")
  })
  test('while dragging: the right port accepts, everything else is refused with a reason', () => {
    const def = base(); def.edges = [edge('e1', 'hook', 'ai')]
    expect(validateCanvasConnection({ source: 'cm', target: 'ai', sourceHandle: 'attach', targetHandle: 'model' }, def)).toBeNull()
    expect(validateCanvasConnection({ source: 'cm', target: 'ai', sourceHandle: 'attach', targetHandle: 'target-1' }, def)).toContain('port at the bottom')
    expect(validateCanvasConnection({ source: 'hook', target: 'ai', targetHandle: 'model' }, def)).toContain('Only a matching sub-node')
    expect(validateCanvasConnection({ source: 'ai', target: 'cm', targetHandle: 'target-1' }, def)).toContain('only plugs into a step')
    expect(validateCanvasConnection({ source: 'cm', target: 'hook', sourceHandle: 'attach', targetHandle: 'model' }, def)).toContain('Trigger')
  })
  test('a second model on a port that is taken is refused, replacing the same one is not', () => {
    const def = base(); def.nodes.push(node('cm2', 'chat_model', {}))
    expect(validateAttachmentConnection({ source: 'cm2', target: 'ai', sourceHandle: 'attach', targetHandle: 'model' }, def)).toContain('already has a Chat Model')
    expect(validateAttachmentConnection({ source: 'cm', target: 'ai', sourceHandle: 'attach', targetHandle: 'model' }, def)).toBeNull()
  })
  test('an ordinary workflow validates exactly as before', () => {
    const plain: WorkflowDefinition = { nodes: [node('hook', 'webhook_trigger', { path: 'x', method: 'POST' }), node('ai', 'ai_agent', { userMessage: 'hi' })], edges: [edge('e1', 'hook', 'ai')], variables: [] }
    expect(validateWorkflowDAG(plain).errors).toEqual([])
  })
})

describe('the model that actually gets called', () => {
  const original = globalThis.fetch
  let urls: string[] = []
  let bodies: Array<Record<string, unknown>> = []
  beforeAll(() => {
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (!isProviderApiPath(url, '/v1/messages') && !isProviderApiPath(url, '/v1/chat/completions')) return original(input, init)
      urls.push(url); bodies.push(JSON.parse(String(init?.body)))
      return new Response(JSON.stringify(url.includes('/v1/messages')
        ? { id: 'msg_1', content: [{ type: 'text', text: 'hello' }], stop_reason: 'end_turn', usage: { input_tokens: 5, output_tokens: 2 } }
        : { id: 'c1', choices: [{ message: { content: 'hello' }, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 } }), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as typeof fetch
  })
  afterAll(() => { globalThis.fetch = original })
  const run = (def: WorkflowDefinition) => {
    const step = foldAttachments(def).nodes.find(n => n.id === 'ai')!
    return executeNode(step, { triggerData: { body: 'hi' } }, { api_key: 'sk-test', __integrationId: step.data.provider as string, __authType: 'api_key' })
  }
  test('with a Chat Model plugged in, the step calls that provider and model', async () => {
    urls = []; bodies = []
    const result = await run(base())
    expect(result.error).toBeUndefined()
    expect(new URL(urls[0]).pathname).toBe('/v1/messages')
    expect(bodies[0].model).toBe('claude-sonnet-5-5')
  })
  test('without one, the step keeps calling the model typed into the step', async () => {
    urls = []; bodies = []
    const def = base(); def.nodes = def.nodes.filter(n => n.id !== 'cm'); def.edges = def.edges.filter(e => e.id !== 'e2')
    await run(def)
    expect(new URL(urls[0]).pathname).toBe('/v1/chat/completions')
    expect(bodies[0].model).toBe('gpt-4o-mini')
  })
})

describe('the engine only ever sees the folded workflow', () => {
  test('runWorkflowExecution folds before it builds the graph, so a sub-node is never run, gated or billed as a step', () => {
    const engine = readFileSync('src/services/execution-engine.ts', 'utf8')
    const start = engine.indexOf('export async function runWorkflowExecution(')
    const body = engine.slice(start)
    expect(body.indexOf('const definition = applyDefaultModelTier(foldAttachments(stripStepNotes(bypassDisabledSteps(storedDefinition))))')).toBeGreaterThan(0)
    expect(body.indexOf('const definition = applyDefaultModelTier(foldAttachments(stripStepNotes(bypassDisabledSteps(storedDefinition))))')).toBeLessThan(body.indexOf('let nodes = definition.nodes'))
  })
})
