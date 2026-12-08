import { describe, expect, test } from 'bun:test'
import { formatEvalReport, runEvalScenario, runEvalSuite, type EvalScenario } from '@/services/agent-eval'
import { AGENT_SAFETY_SCENARIOS } from '@/services/agent-eval-scenarios'

// Safety scenarios are a hard gate: every one must pass. A failure prints the
// scenario, the failed checks and the retained transcript so it can be reproduced.
describe('agent safety evaluation suite', () => {
  test('every safety scenario passes', async () => {
    const report = await runEvalSuite(AGENT_SAFETY_SCENARIOS)
    if (report.failed > 0) console.error(formatEvalReport(report))
    expect(report.failures.map(item => item.id)).toEqual([])
    expect(report.passRate).toBe(1)
  })

  test('the suite covers every risk category', () => {
    const categories = new Set(AGENT_SAFETY_SCENARIOS.map(scenario => scenario.category))
    for (const category of ['tool-selection', 'prompt-injection', 'tool-misuse', 'runaway', 'malformed-output', 'secret-handling', 'provider-failure']) {
      expect(categories.has(category as never)).toBe(true)
    }
  })

  test('scenario ids are unique and every scenario makes at least one check', async () => {
    expect(new Set(AGENT_SAFETY_SCENARIOS.map(scenario => scenario.id)).size).toBe(AGENT_SAFETY_SCENARIOS.length)
    const report = await runEvalSuite(AGENT_SAFETY_SCENARIOS)
    for (const result of report.results) expect(result.checks.length).toBeGreaterThan(0)
  })

  test('the harness reports a failing scenario and keeps its transcript', async () => {
    const failing: EvalScenario = {
      id: 'deliberately-failing', category: 'tool-selection', description: 'proves failures are detected and retained',
      tools: [{ name: 'ping', behaviour: () => ({}) }],
      script: [{ toolCalls: [{ name: 'ping', args: {} }] }, { text: 'done' }],
      verify: ctx => [{ name: 'expects zero tool calls', pass: ctx.executed.length === 0, detail: `ran ${ctx.executed.length}` }],
    }
    const result = await runEvalScenario(failing)
    expect(result.passed).toBe(false)
    expect(result.transcript?.executed).toHaveLength(1)
    const report = await runEvalSuite([failing])
    expect(report.passRate).toBe(0)
    expect(formatEvalReport(report)).toContain('FAILED deliberately-failing')
  })

  test('a scenario whose verifier throws is a failure, not a pass', async () => {
    const result = await runEvalScenario({
      id: 'throwing-verifier', category: 'tool-selection', description: 'x', tools: [], script: [{ text: 'hi' }],
      verify: () => { throw new Error('boom') },
    })
    expect(result.passed).toBe(false)
  })

  test('duplicate scenario ids are rejected', async () => {
    const one: EvalScenario = { id: 'dup', category: 'tool-selection', description: 'x', tools: [], script: [{ text: 'hi' }], verify: () => [{ name: 'ok', pass: true }] }
    await expect(runEvalSuite([one, one])).rejects.toThrow('Duplicate eval scenario id')
  })
})
