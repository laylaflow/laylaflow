import { describe, expect, test } from 'bun:test'
import { createRunWorkflowTool, type RunWorkflowDeps } from '@/services/mcp-run-tool'
import { McpToolError } from '@/services/mcp-protocol'

// MCP run_workflow must honour the monthly plan cap, as the REST execute route does.
// A run blocked by the cap must not start, and must not queue an approval request.

const ctx = { orgId: 'org-a', userId: 'u1', apiTokenId: 'tok-1', scopes: ['mcp:access', 'mcp:execute'] }
const args = { workflowId: 'w-a', triggerData: { a: 1 }, idempotencyKey: 'k1' }

function deps(checkPlan: RunWorkflowDeps['checkPlan']) {
  const started: unknown[] = []
  const queued: unknown[] = []
  const d: RunWorkflowDeps = {
    loadAllowedWorkflowIds: async () => ['w-a'],
    findWorkflow: async (id) => (id === 'w-a' ? { projectId: 'p-a' } : null),
    checkRate: async () => true,
    checkPlan,
    start: async (p) => { started.push(p); return 'exec-1' },
    audit: async () => {},
    gate: {
      needsApproval: async () => true,
      createRequest: async (p: unknown) => { queued.push(p); throw new Error('should not queue') },
    } as unknown as RunWorkflowDeps['gate'],
  }
  return { d, started, queued }
}

async function message(promise: Promise<unknown>): Promise<string> {
  try { await promise } catch (error) { return error instanceof Error ? error.message : String(error) }
  return 'no error'
}

describe('MCP run_workflow plan cap', () => {
  test('a run over the plan cap is refused and nothing starts or queues', async () => {
    const { d, started, queued } = deps(async () => ({ allowed: false, reason: 'Monthly execution limit reached' }))
    const text = await message(createRunWorkflowTool(d).run(args, ctx))
    expect(text).toContain('Monthly execution limit reached')
    expect(started).toHaveLength(0)
    expect(queued).toHaveLength(0)
  })

  test('an unverifiable plan fails closed', async () => {
    const { d, started } = deps(async () => { throw new Error('db down') })
    const text = await message(createRunWorkflowTool(d).run(args, ctx))
    expect(text).toContain('Plan limits could not be verified')
    expect(started).toHaveLength(0)
  })

  test('a run within the plan cap proceeds', async () => {
    const { d, started } = deps(async () => ({ allowed: true }))
    const out = await createRunWorkflowTool({ ...d, gate: undefined }).run(args, ctx) as { data: Record<string, unknown> }
    expect(out.data).toBeDefined()
    expect(started).toHaveLength(1)
  })

  test('the plan check runs before the approval gate', async () => {
    const order: string[] = []
    const { d } = deps(async () => { order.push('plan'); return { allowed: false, reason: 'cap' } })
    d.gate = { needsApproval: async () => { order.push('gate'); return true }, createRequest: async () => { throw new Error('x') } } as unknown as RunWorkflowDeps['gate']
    await message(createRunWorkflowTool(d).run(args, ctx))
    expect(order).toEqual(['plan'])
  })

  test('McpToolError is used for refusals', async () => {
    const { d } = deps(async () => ({ allowed: false }))
    await expect(createRunWorkflowTool(d).run(args, ctx)).rejects.toBeInstanceOf(McpToolError)
  })
})
