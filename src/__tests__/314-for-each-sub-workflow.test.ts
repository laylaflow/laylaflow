import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { FOR_EACH_ALLOWED_TYPES, forEachLimits, readForEachSetting } from '../services/for-each'

describe('Run once per item on a Sub-workflow step', () => {
  test('sub_workflow is allowed and capped like other expensive steps', () => {
    expect(FOR_EACH_ALLOWED_TYPES.has('sub_workflow')).toBe(true)
    expect(forEachLimits('sub_workflow')).toEqual({ defaultMax: 20, hardMax: 50 })
    expect(forEachLimits('http_request')).toEqual({ defaultMax: 50, hardMax: 10000 })
    expect(readForEachSetting({ forEach: '{{ read.records }}', forEachMax: 500 }, 'sub_workflow')?.max).toBe(50)
  })

  test('approvals and triggers still cannot loop', () => {
    expect(FOR_EACH_ALLOWED_TYPES.has('human_approval')).toBe(false)
    expect(FOR_EACH_ALLOWED_TYPES.has('webhook_trigger')).toBe(false)
  })

  const engine = readFileSync('src/services/execution-engine.ts', 'utf8')

  test('each item gets its own child run through a per-item idempotency key', () => {
    expect(engine).toContain('JSON.stringify([parentExecutionId, node.id, loopIndex])')
    expect(engine).toContain('JSON.stringify([parentExecutionId, node.id])')
  })

  test('the shared child lookup is skipped inside a loop so items never share a child', () => {
    expect(engine).toMatch(/loopIndex !== undefined\s*\?\s*\{ data: null, error: null \}/)
  })

  test('the loop hands each item index to the sub-workflow runner', () => {
    expect(engine).toContain("stepNode.type === 'sub_workflow'")
    expect(engine).toContain('Number(stepContext.index)')
  })
})
