import { describe, expect, test } from 'bun:test'
import { createRunWorkflowTool, type RunWorkflowDeps } from '@/services/mcp-run-tool'
import { createCancelExecutionTool, createGetRunRequestTool, createRetryExecutionTool, type OwnedExecution, type RunControlDeps } from '@/services/mcp-run-control-tools'
import { RunRequestCapError, type RunGateStore, type RunRequestRow } from '@/services/mcp-run-requests'
import { McpToolError } from '@/services/mcp-protocol'

const ctx = { orgId: 'org-a', userId: 'u1', apiTokenId: 'tok-1', scopes: ['mcp:access', 'mcp:execute'] }

function fakeGate(needs: boolean | null) {
  const rows = new Map<string, RunRequestRow & { tokenId: string }>()
  const store: RunGateStore = {
    async needsApproval() { return needs },
    async createRequest(input) {
      if (cap) throw new RunRequestCapError('Too many runs are waiting for approval. Ask an owner or admin to review them.')
      const k = `${input.tokenId}:${input.idempotencyKey}`
      const hit = rows.get(k)
      if (hit) return { row: hit, created: false }
      const row = { id: `mrr-${rows.size + 1}`, tokenId: input.tokenId, workflowId: input.workflowId, status: 'pending' as const, executionId: null, error: null, requestSha256: input.requestSha256, expiresAt: '2999-01-01T00:00:00Z' }
      rows.set(k, row)
      return { row, created: true }
    },
    async getForToken(tokenId, _org, id) { return [...rows.values()].find((r) => r.id === id && r.tokenId === tokenId) ?? null },
  }
  let cap = false
  return { store, rows, setCap: (v: boolean) => { cap = v } }
}

function runDeps(gate: RunGateStore | undefined) {
  const started: Array<Record<string, unknown>> = []
  const deps: RunWorkflowDeps = {
    gate,
    loadAllowedWorkflowIds: async () => ['w-a'],
    findWorkflow: async (id) => (id === 'w-a' ? { projectId: 'p-a' } : null),
    checkRate: async () => true,
    checkPlan: async () => ({ allowed: true }),
    start: async (p) => { started.push(p as unknown as Record<string, unknown>); return 'exec-1' },
    audit: async () => {},
  }
  return { deps, started }
}
const args = (extra: Record<string, unknown> = {}) => ({ workflowId: 'w-a', triggerData: { a: 1 }, idempotencyKey: 'k1', ...extra })
const msg = async (p: Promise<unknown>) => { try { await p; return '' } catch (e) { return e instanceof McpToolError ? e.message : `OTHER:${String(e)}` } }

describe('run_workflow approval gate', () => {
  test('a gated token queues the run and starts nothing', async () => {
    const g = fakeGate(true); const { deps, started } = runDeps(g.store)
    const out = await createRunWorkflowTool(deps).run(args(), ctx) as { data: Record<string, unknown> }
    expect(out.data).toMatchObject({ status: 'pending_approval', requestId: 'mrr-1' })
    expect(started).toHaveLength(0)
  })
  test('repeating the same key and input returns the same request, a different input is refused', async () => {
    const g = fakeGate(true); const { deps, started } = runDeps(g.store)
    const tool = createRunWorkflowTool(deps)
    const a = await tool.run(args(), ctx) as { data: Record<string, unknown> }
    const b = await tool.run(args(), ctx) as { data: Record<string, unknown> }
    expect(b.data.requestId).toBe(a.data.requestId)
    expect(g.rows.size).toBe(1)
    expect(await msg(tool.run(args({ triggerData: { a: 2 } }), ctx))).toContain('already used for a different request')
    expect(started).toHaveLength(0)
  })
  test('an ungated token still starts the run at once, with the namespaced key', async () => {
    const g = fakeGate(false); const { deps, started } = runDeps(g.store)
    const out = await createRunWorkflowTool(deps).run(args(), ctx) as { data: Record<string, unknown> }
    expect(out.data).toEqual({ executionId: 'exec-1', status: 'started' })
    expect(started[0]).toMatchObject({ idempotencyKey: 'mcp:tok-1:k1' })
  })
  test('if the setting cannot be read, nothing runs and nothing is queued (fails closed)', async () => {
    const g = fakeGate(null); const { deps, started } = runDeps(g.store)
    expect(await msg(createRunWorkflowTool(deps).run(args(), ctx))).toContain('approval setting')
    expect(started).toHaveLength(0); expect(g.rows.size).toBe(0)
  })
  test('a failing gate store also fails closed', async () => {
    const { deps, started } = runDeps({ needsApproval: async () => { throw new Error('db down') }, createRequest: async () => { throw new Error('x') }, getForToken: async () => null })
    expect(await msg(createRunWorkflowTool(deps).run(args(), ctx))).toContain('approval setting')
    expect(started).toHaveLength(0)
  })
  test('allowlist and rate checks still come first', async () => {
    const g = fakeGate(true); const { deps } = runDeps(g.store)
    expect(await msg(createRunWorkflowTool(deps).run(args({ workflowId: 'w-other' }), ctx))).toContain('not enabled')
    expect(g.rows.size).toBe(0)
  })
  test('too many waiting requests gives a clear message', async () => {
    const g = fakeGate(true); g.setCap(true); const { deps } = runDeps(g.store)
    expect(await msg(createRunWorkflowTool(deps).run(args(), ctx))).toContain('waiting for approval')
  })
})

describe('get_run_request', () => {
  test('shows status and execution id only for this token, other tokens look missing', async () => {
    const g = fakeGate(true); const { deps } = runDeps(g.store)
    const queued = await createRunWorkflowTool(deps).run(args(), ctx) as { data: { requestId: string } }
    const tool = createGetRunRequestTool({ gate: g.store })
    const mine = await tool.run({ requestId: queued.data.requestId }, ctx) as { data: Record<string, unknown> }
    expect(mine.data).toMatchObject({ status: 'pending', workflowId: 'w-a' })
    expect(await msg(tool.run({ requestId: queued.data.requestId }, { ...ctx, apiTokenId: 'tok-2' }))).toBe('Run request not found')
    expect(await msg(tool.run({ requestId: 'nope' }, ctx))).toBe('Run request not found')
  })
})

function controlDeps(exec: OwnedExecution | null, over: Partial<RunControlDeps> = {}) {
  const calls = { cancel: [] as string[], run: [] as Array<Record<string, unknown>>, audit: [] as string[] }
  const deps: RunControlDeps = {
    loadOwnedExecution: async (id, tokenId) => (exec && exec.id === id && tokenId === 'tok-1' ? exec : null),
    hasUnsafeRetryNode: async () => false,
    cancel: async (id) => { calls.cancel.push(id) },
    audit: async (e) => { calls.audit.push(e.action) },
    gate: fakeGate(true).store,
    run: async (a) => { calls.run.push(a); return { data: { status: 'pending_approval', requestId: 'mrr-9' } } },
    ...over,
  }
  return { deps, calls }
}
const exec = (status: string): OwnedExecution => ({ id: 'e1', workflowId: 'w-a', status, triggerData: { a: 1 } })

describe('cancel_execution', () => {
  test('cancels a running execution that this token started and audits it', async () => {
    const { deps, calls } = controlDeps(exec('running'))
    const out = await createCancelExecutionTool(deps).run({ executionId: 'e1' }, ctx) as { data: unknown }
    expect(out.data).toEqual({ executionId: 'e1', status: 'cancelled' }); expect(calls.cancel).toEqual(['e1']); expect(calls.audit).toEqual(['mcp.execution_cancel'])
  })
  test('an execution this token did not start looks missing and is not touched', async () => {
    const { deps, calls } = controlDeps(exec('running'))
    expect(await msg(createCancelExecutionTool(deps).run({ executionId: 'e1' }, { ...ctx, apiTokenId: 'tok-2' }))).toContain('not started by this token')
    expect(await msg(createCancelExecutionTool(deps).run({ executionId: 'zzz' }, ctx))).toContain('not started by this token')
    expect(calls.cancel).toHaveLength(0)
  })
  test('finished executions are refused', async () => {
    for (const status of ['success', 'failed', 'cancelled']) {
      const { deps, calls } = controlDeps(exec(status))
      expect(await msg(createCancelExecutionTool(deps).run({ executionId: 'e1' }, ctx))).toContain(`already ${status}`)
      expect(calls.cancel).toHaveLength(0)
    }
  })
  test('a failing cancel gives a generic error', async () => {
    const { deps } = controlDeps(exec('running'), { cancel: async () => { throw new Error('secret db detail') } })
    expect(await msg(createCancelExecutionTool(deps).run({ executionId: 'e1' }, ctx))).toBe('Could not cancel the execution')
  })
})

describe('retry_execution', () => {
  test('retries a failed run through run_workflow (so allowlist, gate and rate limit apply) with the old input', async () => {
    const { deps, calls } = controlDeps(exec('failed'))
    const out = await createRetryExecutionTool(deps).run({ executionId: 'e1', idempotencyKey: 'retry-1' }, ctx) as { data: Record<string, unknown> }
    expect(calls.run).toEqual([{ workflowId: 'w-a', triggerData: { a: 1 }, idempotencyKey: 'retry-1' }])
    expect(out.data.status).toBe('pending_approval')
  })
  test('only failed runs of this token, and never one that may have caused a side effect', async () => {
    for (const status of ['running', 'success', 'cancelled']) {
      const { deps, calls } = controlDeps(exec(status))
      expect(await msg(createRetryExecutionTool(deps).run({ executionId: 'e1', idempotencyKey: 'k' }, ctx))).toContain('Only failed')
      expect(calls.run).toHaveLength(0)
    }
    const other = controlDeps(exec('failed'))
    expect(await msg(createRetryExecutionTool(other.deps).run({ executionId: 'e1', idempotencyKey: 'k' }, { ...ctx, apiTokenId: 'tok-2' }))).toContain('not started by this token')
    const unsafe = controlDeps(exec('failed'), { hasUnsafeRetryNode: async () => true })
    expect(await msg(createRetryExecutionTool(unsafe.deps).run({ executionId: 'e1', idempotencyKey: 'k' }, ctx))).toContain('external side effect')
    expect(unsafe.calls.run).toHaveLength(0)
    const unreadable = controlDeps(exec('failed'), { hasUnsafeRetryNode: async () => { throw new Error('x') } })
    expect(await msg(createRetryExecutionTool(unreadable.deps).run({ executionId: 'e1', idempotencyKey: 'k' }, ctx))).toContain('Could not check')
    expect(unreadable.calls.run).toHaveLength(0)
  })
  test('the idempotency key is required', async () => {
    const { deps } = controlDeps(exec('failed'))
    expect(await msg(createRetryExecutionTool(deps).run({ executionId: 'e1' }, ctx))).toContain('idempotencyKey')
  })
})
