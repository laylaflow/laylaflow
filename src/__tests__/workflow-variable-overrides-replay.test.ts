import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const engine = readFileSync(join(import.meta.dir, '../services/execution-engine.ts'), 'utf8')
const retryRoute = readFileSync(join(import.meta.dir, '../app/api/v1/executions/[id]/retry/route.ts'), 'utf8')
const resumeRoute = readFileSync(join(import.meta.dir, '../app/api/v1/executions/[id]/resume/route.ts'), 'utf8')

describe('per-run variable overrides carry through replay, retry and resume', () => {
  it('replay, replay from a step and debug replay read the stored overrides against the run definition', () => {
    expect(engine).toContain('variableOverrides: carriedVariableOverrides(workflowSnapshot.variables, replayTriggerData)')
    expect(engine).toContain('variableOverrides: carriedVariableOverrides(currentDefinition.variables, replayTriggerData)')
    expect(engine).toContain('variableOverrides: carriedVariableOverrides(patchedDefinition.variables, replayTriggerData)')
  })

  it('the helper validates the stored overrides and never reads them from anywhere else', () => {
    const start = engine.indexOf('function carriedVariableOverrides(')
    const body = engine.slice(start, engine.indexOf('\n}\n', start))
    expect(body).toContain('readRunVariableOverrides(variables,')
  })

  it('the retry and resume routes pass the stored overrides, validated against their definition', () => {
    expect(retryRoute).toContain('variableOverrides: readRunVariableOverrides(workflowDefinition.variables,')
    expect(resumeRoute).toContain('variableOverrides: readRunVariableOverrides((resumeDefinition as import(\'@/lib/types\').WorkflowDefinition).variables,')
  })
})
