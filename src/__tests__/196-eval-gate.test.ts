/**
 * Release gate for the agent safety evals: `bun run evals:gate` runs just this file; CI runs it as its own
 * named step and again inside `bun test`.
 *
 * Rewrite the baseline after deliberately adding scenarios: EVAL_WRITE_BASELINE=1 bun run evals:gate
 */
import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import { formatEvalReport, runEvalSuite, type EvalReport } from '@/services/agent-eval'
import { AGENT_SAFETY_SCENARIOS } from '@/services/agent-eval-scenarios'
import { AGENT_DELEGATION_SCENARIOS } from '@/services/agent-eval-delegation-scenarios'
import { AGENT_MCP_SCENARIOS } from '@/services/agent-eval-mcp-scenarios'
import { AGENT_MEMORY_SCENARIOS } from '@/services/agent-eval-memory-scenarios'
import { baselineFromReport, evaluateEvalGate, parseMinPassRate, type EvalBaseline } from '@/services/agent-eval-gate'
import { mockProviderDns } from './provider-test-dns'

mockProviderDns()
const BASELINE_PATH = 'scripts/eval-baseline.json'

const fakeReport = (byCategory: Record<string, [number, number]>, failures: string[] = []): EvalReport => {
  const total = Object.values(byCategory).reduce((n, [t]) => n + t, 0)
  const passed = Object.values(byCategory).reduce((n, [, p]) => n + p, 0)
  return {
    total, passed, failed: total - passed, passRate: total === 0 ? 0 : passed / total,
    byCategory: Object.fromEntries(Object.entries(byCategory).map(([k, [t, p]]) => [k, { total: t, passed: p }])),
    results: [], failures: failures.map(id => ({ id, category: 'runaway', passed: false, checks: [] }) as never),
  }
}

describe('gate rules', () => {
  const baseline: EvalBaseline = { runaway: 5, memory: 12 }
  test('passes when everything passes and no category shrank; new scenarios and categories are fine', () => {
    expect(evaluateEvalGate(fakeReport({ runaway: [5, 5], memory: [12, 12] }), baseline).ok).toBe(true)
    expect(evaluateEvalGate(fakeReport({ runaway: [6, 6], memory: [12, 12], extra: [1, 1] }), baseline).ok).toBe(true)
  })
  test('fails on any failing scenario and names it', () => {
    const v = evaluateEvalGate(fakeReport({ runaway: [5, 4], memory: [12, 12] }, ['loop-not-stopped']), baseline)
    expect(v.ok).toBe(false)
    expect(v.problems.join('\n')).toContain('loop-not-stopped')
    expect(v.problems.join('\n')).toContain('Pass rate')
  })
  test('a looser threshold tolerates failures, but a shrunken category still fails', () => {
    expect(evaluateEvalGate(fakeReport({ runaway: [5, 4], memory: [12, 12] }), baseline, 0.9).ok).toBe(true)
    const shrunk = evaluateEvalGate(fakeReport({ runaway: [4, 4], memory: [12, 12] }), baseline)
    expect(shrunk.ok).toBe(false)
    expect(shrunk.problems.join('\n')).toContain('runaway has 4 scenarios, below the baseline of 5')
  })
  test('a deleted category and an empty suite both fail', () => {
    expect(evaluateEvalGate(fakeReport({ runaway: [5, 5] }), baseline).problems.join('\n')).toContain('memory has 0 scenarios')
    expect(evaluateEvalGate(fakeReport({}), {}).ok).toBe(false)
  })
  test('threshold parsing falls back to 100% on anything odd', () => {
    expect(parseMinPassRate(undefined)).toBe(1)
    expect(parseMinPassRate('')).toBe(1)
    expect(parseMinPassRate('0.95')).toBe(0.95)
    for (const bad of ['0', '-1', '2', 'abc', 'NaN']) expect(parseMinPassRate(bad)).toBe(1)
  })
  test('the baseline derived from a report lists each category count, sorted', () => {
    expect(baselineFromReport(fakeReport({ b: [2, 2], a: [3, 1] }))).toEqual({ a: 3, b: 2 })
  })
})

describe('agent safety eval gate (release blocker)', () => {
  test('every scripted scenario passes and no category has shrunk below the committed baseline', async () => {
    const report = await runEvalSuite([...AGENT_SAFETY_SCENARIOS, ...AGENT_DELEGATION_SCENARIOS, ...AGENT_MCP_SCENARIOS, ...AGENT_MEMORY_SCENARIOS])
    if (process.env.EVAL_WRITE_BASELINE === '1') {
      fs.writeFileSync(BASELINE_PATH, JSON.stringify(baselineFromReport(report), null, 2) + '\n')
      return
    }
    const baseline: EvalBaseline = JSON.parse(fs.readFileSync(BASELINE_PATH, 'utf8'))
    const verdict = evaluateEvalGate(report, baseline, parseMinPassRate(process.env.EVAL_MIN_PASS_RATE))
    if (!verdict.ok) console.error(formatEvalReport(report) + '\n' + verdict.problems.map(p => `  - ${p}`).join('\n'))
    expect(verdict.problems).toEqual([])
  }, 60_000)
})
