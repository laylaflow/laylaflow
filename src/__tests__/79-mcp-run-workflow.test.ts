import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { validateMcpExecuteGrant } from '@/lib/api-token-scopes'
import { IdempotencyConflictError } from '@/services/execution-engine'
import { McpToolError, type McpToolContext } from '@/services/mcp-protocol'
import { createRunWorkflowTool, type RunWorkflowDeps } from '@/services/mcp-run-tool'

const ctx: McpToolContext = { orgId: 'org-1', userId: 'user-1', apiTokenId: 'tok-1', scopes: ['mcp:access', 'mcp:execute'] }
const NOT_ENABLED = 'This workflow is not enabled for this token'

function makeDeps(overrides: Partial<RunWorkflowDeps> = {}) {
  const calls = { start: [] as any[], audit: [] as any[] }
  const deps: RunWorkflowDeps = {
    async loadAllowedWorkflowIds() { return ['w1'] },
    async findWorkflow(id) { return id === 'w1' ? { projectId: 'p1' } : null },
    async checkRate() { return true },
    async checkPlan() { return { allowed: true } },
    async start(params) { calls.start.push(params); return 'exec-1' },
    async audit(entry) { calls.audit.push(entry) },
    ...overrides,
  }
  return { deps, calls, tool: createRunWorkflowTool(deps) }
}

const args = (extra: Record<string, unknown> = {}) => ({ workflowId: 'w1', idempotencyKey: 'key-1', ...extra })

describe('run_workflow allowlist and fail-closed behaviour', () => {
  test('starts an allowed workflow with a token-namespaced idempotency key and audits it', async () => {
    const { tool, calls } = makeDeps()
    const result = await tool.run(args({ triggerData: { a: 1 } }), ctx)
    expect(result.data).toEqual({ executionId: 'exec-1', status: 'started' })
    expect(calls.start).toEqual([{ workflowId: 'w1', projectId: 'p1', userId: 'user-1', triggerData: { a: 1 }, idempotencyKey: 'mcp:tok-1:key-1' }])
    expect(calls.audit).toEqual([{ orgId: 'org-1', userId: 'user-1', apiTokenId: 'tok-1', workflowId: 'w1', executionId: 'exec-1' }])
  })

  test('refuses workflows not on the allowlist, with one message for every denial reason', async () => {
    const cases: Array<Partial<RunWorkflowDeps>> = [
      { async loadAllowedWorkflowIds() { return ['other'] } },
      { async loadAllowedWorkflowIds() { return [] } },
      { async loadAllowedWorkflowIds() { return null } },
      { async findWorkflow() { return null } },
    ]
    for (const override of cases) {
      const { tool, calls } = makeDeps(override)
      await expect(tool.run(args(), ctx)).rejects.toThrow(NOT_ENABLED)
      expect(calls.start).toHaveLength(0)
    }
  })

  test('never reaches the engine when the rate limit is hit or the limiter is down', async () => {
    const limited = makeDeps({ async checkRate() { return false } })
    await expect(limited.tool.run(args(), ctx)).rejects.toThrow('rate limit')
    const down = makeDeps({ async checkRate() { throw new Error('redis down') } })
    await expect(down.tool.run(args(), ctx)).rejects.toThrow('rate limiter unavailable')
    expect(limited.calls.start.length + down.calls.start.length).toBe(0)
  })
})

describe('run_workflow engine outcomes', () => {
  test('idempotency conflicts are reported to the client', async () => {
    const { tool } = makeDeps({ async start() { throw new IdempotencyConflictError() } })
    await expect(tool.run(args(), ctx)).rejects.toBeInstanceOf(McpToolError)
  })

  test('inactive or invalid workflows give a clear message, unexpected errors are hidden', async () => {
    const inactive = makeDeps({ async start() { throw new Error('Workflow is inactive and cannot be executed') } })
    await expect(inactive.tool.run(args(), ctx)).rejects.toThrow('Workflow is inactive')
    const boom = makeDeps({ async start() { throw new Error('connection to 10.0.0.5:5432 refused') } })
    await expect(boom.tool.run(args(), ctx)).rejects.toThrow('Could not start the workflow')
    await expect(boom.tool.run(args(), ctx)).rejects.not.toThrow('10.0.0.5')
  })

  test('a failing audit write does not turn a started run into an error', async () => {
    const { tool } = makeDeps({ async audit() { throw new Error('audit down') } })
    const result = await tool.run(args(), ctx)
    expect(result.data).toEqual({ executionId: 'exec-1', status: 'started' })
  })
})

describe('run_workflow argument validation', () => {
  test('requires an idempotency key and rejects bad shapes before any lookup', async () => {
    let looked = 0
    const { tool } = makeDeps({ async loadAllowedWorkflowIds() { looked++; return ['w1'] } })
    const bad: Array<Record<string, unknown>> = [
      { workflowId: 'w1' },
      args({ idempotencyKey: '' }),
      args({ idempotencyKey: 'a\nb' }),
      args({ idempotencyKey: 'k'.repeat(129) }),
      args({ unknown: true }),
      args({ triggerData: 'not-an-object' }),
      args({ triggerData: { blob: 'x'.repeat(200_001) } }),
      { idempotencyKey: 'k' },
    ]
    for (const input of bad) await expect(tool.run(input, ctx)).rejects.toBeInstanceOf(McpToolError)
    expect(looked).toBe(0)
  })
})

describe('MCP token grant rules', () => {
  test('mcp:execute needs mcp:access and 1 to 50 valid workflow ids', () => {
    expect(validateMcpExecuteGrant(['mcp:access', 'mcp:execute'], ['w1', 'w1', 'w2'])).toEqual({ workflowIds: ['w1', 'w2'] })
    expect('error' in validateMcpExecuteGrant(['mcp:execute'], ['w1'])).toBe(true)
    expect('error' in validateMcpExecuteGrant(['mcp:access', 'mcp:execute'], undefined)).toBe(true)
    expect('error' in validateMcpExecuteGrant(['mcp:access', 'mcp:execute'], [])).toBe(true)
    expect('error' in validateMcpExecuteGrant(['mcp:access', 'mcp:execute'], Array.from({ length: 51 }, (_, i) => `w${i}`))).toBe(true)
    expect('error' in validateMcpExecuteGrant(['mcp:access', 'mcp:execute'], ['bad id!'])).toBe(true)
    expect('error' in validateMcpExecuteGrant(['mcp:access', 'mcp:execute'], 'w1')).toBe(true)
  })

  test('an allowlist without mcp:execute is refused and read-only tokens need none', () => {
    expect('error' in validateMcpExecuteGrant(['mcp:access'], ['w1'])).toBe(true)
    expect(validateMcpExecuteGrant(['mcp:access', 'workflows:read'], undefined)).toEqual({ workflowIds: [] })
  })

  test('the token route verifies ownership and writes the column only when used', () => {
    const source = readFileSync(join(process.cwd(), 'src/app/api/v1/api-tokens/route.ts'), 'utf8')
    expect(source).toContain('validateMcpExecuteGrant(')
    expect(source).toContain(".in('project_id', projectIds)")
    expect(source).toContain('...(mcpWorkflowIds.length > 0 ? { mcp_allowed_workflow_ids: mcpWorkflowIds, mcp_runs_need_approval: runsNeedApproval } : {})')
    expect(source).toContain("requireOrgRole(ctx, ['owner', 'admin'])")
  })
})
