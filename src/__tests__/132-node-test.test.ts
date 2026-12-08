import { describe, it, expect } from 'bun:test'
import { testBlockReason, getPinned, pinOutput, unpinPatch, withoutPinned, collectTestOutputs, parseNodeTestRequest, MAX_PIN_BYTES } from '@/lib/node-test'
import { resolveWorkflowTemplates } from '@/services/workflow-template'
import { mergeWorkflowNodeOutput } from '@/services/workflow-context'
import { executeNode } from '@/services/execution-engine'
import type { WorkflowDefinition } from '@/lib/types'

const n = (id: string, type: string, data: Record<string, unknown> = {}) => ({ id, type: type as never, position: { x: 0, y: 0 }, data })

describe('testBlockReason', () => {
  it('allows pure transforms and routing steps', () => {
    for (const t of ['set_variable', 'formula', 'code', 'mapper', 'condition', 'router', 'merge', 'iterator', 'aggregator']) expect(testBlockReason(n('a', t))).toBeNull()
  })
  it('allows only credential-free GET/HEAD http', () => {
    expect(testBlockReason(n('a', 'http_request', { method: 'GET' }))).toBeNull()
    expect(testBlockReason(n('a', 'http_request', {}))).toBeNull()
    expect(testBlockReason(n('a', 'http_request', { method: 'head' }))).toBeNull()
    expect(testBlockReason(n('a', 'http_request', { method: 'POST' }))).toContain('POST')
    expect(testBlockReason(n('a', 'http_request', { method: 'GET', credentialId: 'c1' }))).toContain('credential')
  })
  it('blocks every step that reaches outside or waits', () => {
    for (const t of ['slack_message', 'gmail_send', 'openai_completion', 'ai_agent', 'rag_query', 'delay', 'human_approval', 'sub_workflow', 'mcp_tool', 'custom_connector', 'action', 'webhook_trigger']) {
      expect(testBlockReason(n('a', t))).not.toBeNull()
    }
  })
})

describe('pinning', () => {
  it('pins an object and unpins through a merge patch', () => {
    const r = pinOutput({ label: 'x' }, { result: 1 })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(getPinned({ data: r.data })).toEqual({ result: 1 })
    const merged = { ...r.data, ...unpinPatch() }
    expect(getPinned({ data: merged })).toBeNull()
    expect(JSON.parse(JSON.stringify(merged))).toEqual({ label: 'x' })
    expect(withoutPinned(r.data)).toEqual({ label: 'x' })
  })
  it('refuses non-objects and oversized output', () => {
    expect(pinOutput({}, [1]).ok).toBe(false)
    expect(pinOutput({}, 'x').ok).toBe(false)
    expect(pinOutput({}, { big: 'x'.repeat(MAX_PIN_BYTES) }).ok).toBe(false)
  })
})

describe('collectTestOutputs', () => {
  const def: WorkflowDefinition = { nodes: [n('a', 'formula', { pinned: { result: 'pinned' } }), n('b', 'formula'), n('me', 'formula', { pinned: { result: 'self' } })], edges: [], variables: [] }
  it('prefers pinned over last run, skips the tested node, omits nodes with nothing', () => {
    const out = collectTestOutputs(def, 'me', { a: { result: 'run' }, b: { result: 'run-b' }, me: { result: 'x' } })
    expect(out).toEqual({ a: { result: 'pinned' }, b: { result: 'run-b' } })
    expect(collectTestOutputs(def, 'me', {})).toEqual({ a: { result: 'pinned' } })
  })
})

describe('parseNodeTestRequest', () => {
  it('accepts a well-formed body and rejects malformed ones', () => {
    expect(parseNodeTestRequest({ node: { id: 'a', type: 'formula', data: {} } }).ok).toBe(true)
    expect(parseNodeTestRequest(null).ok).toBe(false)
    expect(parseNodeTestRequest({ node: { id: '', type: 'formula' } }).ok).toBe(false)
    expect(parseNodeTestRequest({ node: { id: 'a', type: 'formula' }, outputs: { b: [1] } }).ok).toBe(false)
    expect(parseNodeTestRequest({ node: { id: 'a', type: 'formula' }, triggerData: [] }).ok).toBe(false)
    expect(parseNodeTestRequest({ node: { id: 'a', type: 'formula', data: { x: 'y'.repeat(600_000) } } }).ok).toBe(false)
  })
})

describe('running a node the way the route does', () => {
  it('evaluates against pinned upstream output and trigger data', async () => {
    let context: Record<string, unknown> = { triggerData: { name: 'Ada' } }
    context = mergeWorkflowNodeOutput(context, 'src', { items: [1, 2, 3] })
    const node = n('f', 'formula', { expression: '$["src"].items.length', text: 'Hi {{ trigger.name }}', pinned: { result: '{{ trigger.name }}' } })
    const resolved = { ...node, data: resolveWorkflowTemplates(withoutPinned(node.data), context) }
    expect(resolved.data.text).toBe('Hi Ada')
    expect('pinned' in resolved.data).toBe(false)
    const result = await executeNode(resolved, context, undefined, 5000)
    expect(result.error).toBeUndefined()
    expect(result.output.result).toBe(3)
  })
  it('the engine never templates a pinned sample', () => {
    const out = resolveWorkflowTemplates({ pinned: { text: '{{ trigger.name }}' }, other: '{{ trigger.name }}' }, { triggerData: { name: 'Ada' } })
    expect(out.pinned.text).toBe('{{ trigger.name }}')
    expect(out.other).toBe('Ada')
  })
})

describe('test-node route safety order', () => {
  it('checks access and blocks unsafe steps before executing, with no credentials', async () => {
    const route = await Bun.file('src/app/api/v1/workflows/[id]/test-node/route.ts').text()
    const src = await Bun.file('src/services/node-test-runner.ts').text()
    // The route checks access before it hands over to the shared runner (also used by the MCP test_node tool).
    expect(route.indexOf('verifyOrgAccess')).toBeGreaterThan(-1)
    expect(route.indexOf('verifyOrgAccess')).toBeLessThan(route.indexOf('runNodeTest('))
    const block = src.indexOf('testBlockReason(node)'), exec = src.indexOf('executeNode(resolved')
    expect(block).toBeGreaterThan(-1)
    expect(block).toBeLessThan(exec)
    expect(src).toContain('executeNode(resolved, runContext, undefined,')
    expect(route).not.toMatch(/startExecution/)
    // The route must not start a real execution. supabaseAdmin is now
    // allowed (used only for the webhook-capture auto-fill lookup),
    // but startExecution is still forbidden — the test-node route is
    // stateless and never creates an execution row.
    expect(src).not.toMatch(/startExecution/)
  })
})
