/**
 * §17 Test 5: Worker Crash Recovery
 *
 * AUDIT-008 fix: this file previously reimplemented the error/status
 * shapes `executeNode` and `runWorkflowExecution` produce, without ever
 * calling them. It now registers a real (test-only) node executor that
 * hangs forever, and drives the actual `executeNode` / `runWorkflowExecution`
 * from src/services/execution-engine.ts through a real `Promise.race`
 * timeout — the exact code path a genuinely crashed/hung worker node would
 * hit in production — with `supabaseAdmin.from` monkey-patched to an
 * in-memory fixture table so we can assert on the execution's final
 * persisted status.
 */
import { describe, it, expect, beforeEach } from 'bun:test'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { executeNode, runWorkflowExecution } from '@/services/execution-engine'
import { register, type NodeExecutor } from '@/services/node-executor-registry'
import type { WorkflowDefinition } from '@/lib/types'
import { createFakeSupabaseFrom, type FakeRow } from './supabase-mock'

// A node type that never resolves — simulates a genuinely crashed/hung
// worker (e.g. a connector call against a dead host with no timeout of its
// own), the exact scenario executeNode's Promise.race timeout exists for.
const hangingExecutor: NodeExecutor = {
  type: 'test_hanging_node',
  async execute() {
    return new Promise(() => {
      /* never resolves */
    })
  },
}

// A node type that throws synchronously — the "generic error" case.
const throwingExecutor: NodeExecutor = {
  type: 'test_throwing_node',
  async execute() {
    throw new Error('Connection refused')
  },
}

register(hangingExecutor)
register(throwingExecutor)

const rowsByTable: Record<string, FakeRow[]> = {}

function resetFixtures() {
  for (const key of Object.keys(rowsByTable)) delete rowsByTable[key]
  rowsByTable[TABLES.executions] = [{ id: 'exec-1', status: 'pending', project_id: 'proj-1' }]
  rowsByTable[TABLES.node_executions] = []
  rowsByTable[TABLES.projects] = [{ id: 'proj-1', org_id: 'org-1' }]
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ;(supabaseAdmin as any).from = createFakeSupabaseFrom(rowsByTable)
  // Node failure is persisted by a transactional RPC in production. Emulate its effect on the fake tables.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ;(supabaseAdmin as any).rpc = async (name: string, args: Record<string, string>) => {
    if (name === 'fail_node_and_execution') {
      const row = rowsByTable[TABLES.executions].find(r => r.id === args.p_execution_id)
      if (row) row.status = 'failed'
    }
    return { data: true, error: null }
  }
}

describe('Worker Crash Recovery — real executeNode() timeout race', () => {
  beforeEach(resetFixtures)

  it('a hung node times out rather than blocking forever, and is reported as a retryable TIMEOUT', async () => {
    const result = await executeNode(
      { id: 'node-3', type: 'test_hanging_node', data: {} },
      {},
      undefined,
      50, // tiny timeout so the test doesn't actually wait 5 minutes
    )
    expect(result.error).toBeDefined()
    expect(result.error!.code).toBe('TIMEOUT')
    expect(result.error!.retryable).toBe(true)
    expect(result.durationMs).toBeGreaterThan(0)
  })

  it('a node that throws is reported as a retryable EXECUTION_ERROR', async () => {
    const result = await executeNode(
      { id: 'node-1', type: 'test_throwing_node', data: {} },
      {},
    )
    expect(result.error).toBeDefined()
    expect(result.error!.code).toBe('EXECUTION_ERROR')
    expect(result.error!.message).toBe('Connection refused')
    expect(result.error!.retryable).toBe(true)
  })

  it('an unregistered node type fails fast as non-retryable, rather than hanging', async () => {
    const result = await executeNode(
      { id: 'node-9', type: 'totally_unknown_node_type', data: {} },
      {},
    )
    expect(result.error?.code).toBe('UNKNOWN_NODE_TYPE')
    expect(result.error?.retryable).toBe(false)
    expect(result.durationMs).toBe(0)
  })
})

describe('Worker Crash Recovery — real runWorkflowExecution() never leaves an execution stuck "running"', () => {
  beforeEach(resetFixtures)

  it('marks the execution "failed" (not stuck "running") after a hung node times out', async () => {
    const definition: WorkflowDefinition = {
      nodes: [{ id: 'node-3', type: 'test_hanging_node', data: {} }],
      edges: [],
    } as unknown as WorkflowDefinition

    await runWorkflowExecution('exec-1', definition, {}, 50, 'proj-1')

    const execRow = rowsByTable[TABLES.executions].find(r => r.id === 'exec-1')!
    expect(execRow.status).toBe('failed')
    expect(execRow.status).not.toBe('running')
  })

  it('marks the execution "failed" after a node throws', async () => {
    const definition: WorkflowDefinition = {
      nodes: [{ id: 'node-1', type: 'test_throwing_node', data: {} }],
      edges: [],
    } as unknown as WorkflowDefinition

    await runWorkflowExecution('exec-1', definition, {}, undefined, 'proj-1')

    const execRow = rowsByTable[TABLES.executions].find(r => r.id === 'exec-1')!
    expect(execRow.status).toBe('failed')
  })
})
