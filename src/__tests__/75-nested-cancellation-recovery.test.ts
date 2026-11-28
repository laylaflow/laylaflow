import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

const root = process.cwd()

describe('nested execution cancellation recovery', () => {
  test('cancellation is atomic: a single RPC commits the whole tree, and any RPC failure is surfaced for idempotent retry', () => {
    // After commit a783ad1 ('fix(executions): use atomic descendant
    // cancellation RPC'), cancelExecution no longer traverses the tree
    // in-process. The whole tree transitions atomically via the
    // cancel_execution_tree Postgres RPC. This source-contract test
    // pins the new architecture: a future change that reintroduces
    // in-process traversal would silently lose the atomicity guarantee.
    const engine = fs.readFileSync(path.join(root, 'src/services/execution-engine.ts'), 'utf8')
    const start = engine.indexOf('export async function cancelExecution')
    const end = engine.indexOf('\ntype NodeExecutionResult', start)
    const cancellation = engine.slice(start, end)
    // The single atomic RPC call.
    expect(cancellation).toContain("rpc('cancel_execution_tree'")
    expect(cancellation).toContain('p_execution_id: executionId')
    // Any RPC error must be surfaced so the caller can retry idempotently
    // (the RPC is atomic, so a failed call leaves no partial state).
    expect(cancellation).toContain('Atomic execution-tree cancellation failed')
    expect(cancellation).toContain('Execution cancellation could not be completed; retry the operation')
    // An empty result is also an error — the root must always be in the
    // returned cancelled tree.
    expect(cancellation).toContain('Execution cancellation returned no execution tree')
    // The root execution must be in the cancelled list; otherwise the
    // RPC silently dropped the requested execution.
    expect(cancellation).toContain('Execution cancellation did not include the requested root execution')
  })
})
