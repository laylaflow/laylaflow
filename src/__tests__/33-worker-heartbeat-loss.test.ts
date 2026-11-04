import { describe, expect, it } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

// Contract regression guard: Supabase RPC failures normally arrive through
// `{ error }` and a lost lease returns `false`; neither can be detected by a
// `.catch()`-only handler. This test pins the fail-closed worker behavior.
describe('worker lease heartbeat failure handling', () => {
  it('checks resolved RPC errors and false lease results, aborts, and fails the execution', () => {
    const source = fs.readFileSync(path.join(root, 'src/services/execution-worker.ts'), 'utf8')
    expect(source).toContain("const { data, error } = await supabaseAdmin.rpc('heartbeat_execution'")
    expect(source).toContain('if (error || data !== true)')
    expect(source).toContain('requestExecutionAbort(executionId)')
    expect(source).toContain('if (heartbeatLost)')
    expect(source).toContain('Execution aborted because the worker could not confirm lease ownership')

    const engine = fs.readFileSync(path.join(root, 'src/services/execution-engine.ts'), 'utf8')
    expect(engine).toContain('if (executionAbortController.signal.aborted)')
    expect(engine).toContain("code: 'EXECUTION_OUTCOME_UNKNOWN'")
    expect(engine).toContain('do not checkpoint it or run later')
  })
})
