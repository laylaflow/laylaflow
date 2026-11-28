import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

const root = process.cwd()

describe('execution checkpoint read failures', () => {
  test('a transient context read failure cannot restart from an empty trigger context', () => {
    const engine = fs.readFileSync(path.join(root, 'src/services/execution-engine.ts'), 'utf8')
    const readAt = engine.indexOf("const { data: persistedExecution, error: persistedExecutionError }")
    const guardAt = engine.indexOf('if (persistedExecutionError)', readAt)
    const fallbackAt = engine.indexOf('persistedExecution?.context', guardAt)
    expect(readAt).toBeGreaterThan(-1)
    expect(guardAt).toBeGreaterThan(readAt)
    expect(fallbackAt).toBeGreaterThan(guardAt)
    expect(engine.slice(guardAt, fallbackAt)).toContain('Execution checkpoint context is temporarily unavailable')
    // The explanatory comment sits above the guard, between the read and the guard.
    expect(engine.slice(readAt, fallbackAt)).toContain('repeat already completed')
  })

  test('replay source lookup errors are distinct from a genuinely missing execution', () => {
    const engine = fs.readFileSync(path.join(root, 'src/services/execution-engine.ts'), 'utf8')
    const start = engine.indexOf('export async function replayExecution')
    const end = engine.indexOf('export async function cancelExecution', start)
    const replay = engine.slice(start, end)
    expect(replay).toContain('error: originalExecutionLookupError')
    expect(replay).toContain('if (originalExecutionLookupError)')
    expect(replay).toContain('Execution replay source is temporarily unavailable')
    expect(replay.indexOf('if (originalExecutionLookupError)')).toBeLessThan(replay.indexOf("if (!origExec) throw new Error('Execution not found')"))
  })
})
