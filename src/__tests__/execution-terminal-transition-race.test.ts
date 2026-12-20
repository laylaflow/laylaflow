import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import path from 'node:path'

describe('execution terminal transition race guards', () => {
  const source = readFileSync(path.join(process.cwd(), 'src/services/execution-engine.ts'), 'utf8')
  it('only persists timeout while the execution is still running', () => {
    const start = source.indexOf("status: 'timeout',\n        error: { message: 'Workflow execution timeout'")
    const end = source.indexOf("// Event subscriptions (native webhooks)", start)
    expect(start).toBeGreaterThan(-1)
    expect(source.slice(start, end)).toContain(".eq('status', 'running').select('id').maybeSingle()")
    expect(source.slice(start, end)).toContain("latestStatus === 'cancelled'")
  })
  it('only persists completion while the execution is still running', () => {
    const start = source.indexOf("status: 'completed',\n        finished_at: new Date().toISOString()", source.indexOf('if (!hasError)'))
    const end = source.indexOf('// Event subscriptions: the run completed successfully.', start)
    expect(start).toBeGreaterThan(-1)
    expect(source.slice(start, end)).toContain(".eq('status', 'running').select('id').maybeSingle()")
    expect(source.slice(start, end)).toContain("finalStatus === 'cancelled'")
  })
})
