import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import type { McpToolContext } from '@/services/mcp-protocol'
import { createTestTools, stepsBlockingTestRun, type TestToolDeps, type TestWorkflowRow } from '@/services/mcp-test-tools'
import { firstFailure, shapeStepValue, shapeSteps, STEP_VALUE_MAX_CHARS } from '@/services/execution-steps'

const ctx: McpToolContext = { orgId: 'org-a', userId: 'u1', apiTokenId: 't1', scopes: ['mcp:access', 'workflows:write', 'executions:read'] }
const safeDef = { nodes: [{ id: 'trigger', type: 'manual_trigger', data: {} }, { id: 'calc', type: 'formula', data: {} }], edges: [] }
const wf = (over: Partial<TestWorkflowRow> = {}): TestWorkflowRow => ({ id: 'wf-1', projectId: 'p-a', isValid: true, definition: safeDef, ...over })

function make(opts: { workflow?: TestWorkflowRow | null; statuses?: string[]; rateOk?: boolean; steps?: any[] } = {}) {
  const started: Array<Record<string, unknown>> = []
  const audits: string[] = []
  const calls = { status: 0, node: 0 }
  const seen: Array<Record<string, unknown>> = []
  const statuses = opts.statuses ?? ['completed']
  const deps: TestToolDeps = {
    async loadWorkflow(id, org) { return org === 'org-a' && id === 'wf-1' ? (opts.workflow === undefined ? wf() : opts.workflow) : null },
    async checkRate() { return opts.rateOk ?? true },
    async testNode(input) { calls.node++; seen.push(input as any); return { kind: 'ok', body: { status: 'success', output: { sum: 3 }, nodeId: input.node.id } } },
    async start(p) { started.push(p); return 'exec-1' },
    async getStatus() { const s = statuses[Math.min(calls.status++, statuses.length - 1)]; return { status: s, error: s === 'failed' ? { message: 'boom' } : null } },
    async loadSteps() { return opts.steps ?? [{ nodeId: 'calc', nodeType: 'formula', status: 'success', startedAt: null, finishedAt: null, durationMs: 1, retryCount: 0, error: null }] },
    async sleep() {},
    async listExecutions({ limit }) { return Array.from({ length: Math.min(limit, 2) }, (_, i) => ({ id: `e${i}`, workflow_id: 'wf-1', status: i ? 'failed' : 'completed', triggered_by: 'test', created_at: 'x', finished_at: null, duration_ms: 5, error: i ? { message: 'oops' } : null })) },
    async audit(e) { audits.push(e.executionId) },
  }
  const tools = createTestTools(deps)
  return { tool: (n: string) => tools.find(t => t.name === n)!, started, audits, calls, seen }
}

describe('execution step view', () => {
  test('small values stay as they are and large ones are shortened with their size', () => {
    expect(shapeStepValue({ a: 1 })).toEqual({ value: { a: 1 }, truncated: false })
    const big = shapeStepValue({ text: 'x'.repeat(STEP_VALUE_MAX_CHARS * 2) })
    expect(big.truncated).toBe(true)
    expect((big.value as any).originalLength).toBeGreaterThan(STEP_VALUE_MAX_CHARS)
    expect(String((big.value as any).preview).length).toBe(STEP_VALUE_MAX_CHARS)
  })
  test('steps are redacted, failures are named and the first failing step is found', () => {
    const rows = [
      { node_id: 'a', node_type: 'http_request', status: 'success', input: { apiKey: 'sk-abcdefghijklmnopqrstuvwx', url: 'https://x.test' }, output: { ok: true } },
      { node_id: 'b', node_type: 'formula', status: 'error', input: {}, output: {}, error: { message: 'Bad formula', code: 'FORMULA_INVALID' } },
      { node_id: 'c', node_type: 'formula', status: 'skipped', input: {}, output: {} },
    ]
    const steps = shapeSteps(rows, true)
    expect((steps[0].input as any).apiKey).not.toContain('sk-abcdefghijklmnopqrstuvwx')
    expect(steps[1].error).toEqual({ message: 'Bad formula', code: 'FORMULA_INVALID' })
    expect(firstFailure(steps)).toEqual({ nodeId: 'b', nodeType: 'formula', message: 'Bad formula', code: 'FORMULA_INVALID' })
    expect(shapeSteps(rows, false)[0].input).toBeUndefined()
    expect(firstFailure(shapeSteps([rows[0]], true))).toBeNull()
  })
})

describe('test_workflow', () => {
  test('refuses a workflow with a step that writes to another app, naming it', () => {
    const blockers = stepsBlockingTestRun([{ id: 's', type: 'slack_message', data: {} }, { id: 'g', type: 'gmail_send', data: {} }, { id: 'f', type: 'formula', data: {} }, { id: 'sub', type: 'sub_workflow', data: {} }, { id: 'm', type: 'mcp_tool', data: {} }])
    expect(blockers.map(b => b.nodeId).sort()).toEqual(['g', 'm', 's', 'sub'])
  })
  test('lets safe steps and plain reads through', () => {
    expect(stepsBlockingTestRun([{ id: 'x', type: 'formula', data: {} }, { id: 'ds', type: 'data_store', data: {} }, { id: 'cv', type: 'convert', data: {} }])).toEqual([])
  })
  test('runs a safe draft, waits for the end and returns the steps', async () => {
    const m = make({ statuses: ['running', 'running', 'completed'] })
    const { data } = await m.tool('test_workflow').run({ workflowId: 'wf-1', input: { a: 1 } }, ctx) as { data: any }
    expect(data).toMatchObject({ executionId: 'exec-1', status: 'completed', finished: true, failedStep: null })
    expect(data.steps).toHaveLength(1)
    expect(m.started).toHaveLength(1)
    expect(m.started[0]).toMatchObject({ workflowId: 'wf-1', projectId: 'p-a', userId: 'u1', triggerData: { a: 1 } })
    expect((m.started[0] as { definition: unknown }).definition).toBeTruthy()
    expect(m.audits).toEqual(['exec-1'])
  })
  test('reports a failure with the failing step, and a run still going with a note', async () => {
    const failing = make({ statuses: ['failed'], steps: [{ nodeId: 'calc', nodeType: 'formula', status: 'error', startedAt: null, finishedAt: null, durationMs: 1, retryCount: 0, error: { message: 'Bad formula' } }] })
    const { data } = await failing.tool('test_workflow').run({ workflowId: 'wf-1' }, ctx) as { data: any }
    expect(data.status).toBe('failed'); expect(data.failedStep.nodeId).toBe('calc')
    const slow = make({ statuses: ['running'] })
    const out = await slow.tool('test_workflow').run({ workflowId: 'wf-1', waitSeconds: 1 }, ctx) as { data: any }
    expect(out.data.finished).toBe(false); expect(out.data.note).toContain('get_execution')
  })
  test('refuses unsafe, invalid, unknown and rate-limited cases without starting anything', async () => {
    const unsafe = make({ workflow: wf({ definition: { nodes: [{ id: 's', type: 'slack_message', data: {} }], edges: [] } }) })
    await expect(unsafe.tool('test_workflow').run({ workflowId: 'wf-1' }, ctx)).rejects.toThrow('step "s"')
    await expect(make({ workflow: wf({ isValid: false }) }).tool('test_workflow').run({ workflowId: 'wf-1' }, ctx)).rejects.toThrow('validation problems')
    await expect(make().tool('test_workflow').run({ workflowId: 'wf-1' }, { ...ctx, orgId: 'org-b' })).rejects.toThrow('not found')
    const limited = make({ rateOk: false })
    await expect(limited.tool('test_workflow').run({ workflowId: 'wf-1' }, ctx)).rejects.toThrow('Too many')
    expect(unsafe.started).toEqual([]); expect(limited.started).toEqual([])
  })
})

describe('test_node and captured production data', () => {
  const node = { id: 'calc', type: 'formula', data: {} }
  test('captured webhook payloads are only used when the token can read executions', async () => {
    const m = make()
    await m.tool('test_node').run({ workflowId: 'wf-1', node }, ctx)
    await m.tool('test_node').run({ workflowId: 'wf-1', node }, { ...ctx, scopes: ['mcp:access', 'workflows:write'] })
    expect(m.seen.map(s => s.useCapturedWebhook)).toEqual([true, false])
  })
})

describe('test_node and list_executions', () => {
  test('test_node runs one step through the shared runner and refuses a bad request or another organization', async () => {
    const m = make()
    const { data } = await m.tool('test_node').run({ workflowId: 'wf-1', node: { id: 'calc', type: 'formula', data: {} }, outputs: { a: { x: 1 } } }, ctx) as { data: any }
    expect(data).toMatchObject({ status: 'success', nodeId: 'calc' })
    await expect(m.tool('test_node').run({ workflowId: 'wf-1', node: { type: 'formula' } }, ctx)).rejects.toThrow('node needs an id')
    await expect(m.tool('test_node').run({ workflowId: 'wf-1', node: { id: 'x', type: 'formula' } }, { ...ctx, orgId: 'org-b' })).rejects.toThrow('not found')
    expect(m.calls.node).toBe(1)
  })
  test('list_executions returns short rows and rejects an unknown status', async () => {
    const m = make()
    const { data } = await m.tool('list_executions').run({ limit: 5 }, ctx) as { data: any }
    expect(data.executions).toHaveLength(2); expect(data.executions[1].error).toBe('oops')
    await expect(m.tool('list_executions').run({ status: 'banana' }, ctx)).rejects.toThrow('Invalid status')
  })
  test('is registered and get_execution can return the steps', () => {
    const tools = readFileSync('src/services/mcp-tools.ts', 'utf8')
    expect(tools).toContain('...LAYLAFLOW_MCP_TEST_TOOLS')
    expect(tools).toContain('includeSteps')
    expect(tools).toContain('failedStep: firstFailure(steps)')
  })
  test('Python steps are never tested through an assistant, one step or whole draft', async () => {
    const blockers = stepsBlockingTestRun([{ id: 'py', type: 'python', data: {} }, { id: 'f', type: 'formula', data: {} }])
    expect(blockers.map(b => b.nodeId)).toEqual(['py'])
    expect(blockers[0].why).toContain('Python')
    const m = make()
    await expect(m.tool('test_node').run({ workflowId: 'wf-1', node: { id: 'py', type: 'python', data: { code: 'print(1)' } } }, ctx)).rejects.toThrow('Python')
    expect(m.calls.node).toBe(0)
  })
  test('steps that send a request to a typed-in address are never tested through an assistant', async () => {
    const blockers = stepsBlockingTestRun([{ id: 'h', type: 'http_request', data: { method: 'GET', url: 'https://example.com/?x={{vars.A}}' } }, { id: 'd', type: 'file', data: { operation: 'download', url: 'https://example.com/f' } }, { id: 'r', type: 'file', data: { operation: 'read_text' } }])
    expect(blockers.map(b => b.nodeId)).toEqual(['h', 'd'])
    expect(blockers[0].why).toContain('carry organization data')
    const m = make()
    await expect(m.tool('test_node').run({ workflowId: 'wf-1', node: { id: 'h', type: 'http_request', data: { url: 'https://example.com' } } }, ctx)).rejects.toThrow('carry organization data')
    expect(m.calls.node).toBe(0)
  })
  test('a switched-on workflow is refused, and the checked definition is what runs', async () => {
    const source = readFileSync('src/services/mcp-test-tools.ts', 'utf8')
    expect(source).toContain("if (workflow.isActive) throw new McpToolError('This workflow is switched on.")
    expect(source).toContain('definition: workflow.definition })')
    expect(source).toContain('workflowDefinition: p.definition as WorkflowDefinition')
  })
})
