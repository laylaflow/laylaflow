import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { SandboxBudget, sandboxBudgetConfig, sandboxBusyMessage } from '@/services/sandbox-budget'

function clock(start = 1_000_000) {
  let t = start
  return { now: () => t, advance: (ms: number) => { t += ms } }
}
const config = { budgetMs: 10_000, windowMs: 60_000 }

describe('per-organization sandbox budget', () => {
  it('allows runs until the org has used its share, then refuses', () => {
    const c = clock(); const b = new SandboxBudget(config, c.now)
    expect(b.check('org-a').allowed).toBe(true)
    b.record('org-a', 4_000); c.advance(1_000)
    expect(b.check('org-a').allowed).toBe(true)
    b.record('org-a', 6_000)
    const gate = b.check('org-a')
    expect(gate.allowed).toBe(false)
    if (!gate.allowed) expect(gate.usedMs).toBe(10_000)
  })

  it('one organization hitting its cap does not affect another', () => {
    const c = clock(); const b = new SandboxBudget(config, c.now)
    b.record('org-a', 10_000)
    expect(b.check('org-a').allowed).toBe(false)
    expect(b.check('org-b').allowed).toBe(true)
  })

  it('budget frees up as old runs leave the window, and retryAfter says when', () => {
    const c = clock(); const b = new SandboxBudget(config, c.now)
    b.record('org-a', 6_000); c.advance(20_000)
    b.record('org-a', 6_000)
    const gate = b.check('org-a')
    expect(gate.allowed).toBe(false)
    if (!gate.allowed) expect(gate.retryAfterMs).toBe(40_000) // first run leaves the window 40 s from now
    c.advance(40_001)
    expect(b.check('org-a').allowed).toBe(true)
    expect(b.used('org-a')).toBe(6_000)
  })

  it('a disabled budget (0) never refuses and records nothing', () => {
    const b = new SandboxBudget({ budgetMs: 0, windowMs: 60_000 }, clock().now)
    b.record('org-a', 999_999)
    expect(b.check('org-a').allowed).toBe(true)
    expect(b.used('org-a')).toBe(0)
  })

  it('ignores zero, negative and non-numeric durations', () => {
    const b = new SandboxBudget(config, clock().now)
    b.record('org-a', 0); b.record('org-a', -5); b.record('org-a', Number.NaN)
    expect(b.used('org-a')).toBe(0)
  })

  it('reads the limit from the environment, falling back on bad values', () => {
    expect(sandboxBudgetConfig({}).budgetMs).toBe(20_000)
    expect(sandboxBudgetConfig({ LAYLAFLOW_SANDBOX_MS_PER_MINUTE: '5000' }).budgetMs).toBe(5_000)
    expect(sandboxBudgetConfig({ LAYLAFLOW_SANDBOX_MS_PER_MINUTE: '0' }).budgetMs).toBe(0)
    expect(sandboxBudgetConfig({ LAYLAFLOW_SANDBOX_MS_PER_MINUTE: 'lots' }).budgetMs).toBe(20_000)
    expect(sandboxBudgetConfig({ LAYLAFLOW_SANDBOX_MS_PER_MINUTE: '-1' }).budgetMs).toBe(20_000)
  })

  it('the refusal message is plain and gives a wait time', () => {
    expect(sandboxBusyMessage(1)).toContain('1 second.')
    expect(sandboxBusyMessage(12_400)).toContain('13 seconds')
  })

  it('the JavaScript and Python executors check the budget before running and charge it after', () => {
    const src = readFileSync('src/services/node-executors/logic.ts', 'utf8')
    for (const runner of ['runJsSandbox({', 'runPythonSandbox({']) {
      const at = src.indexOf(`await ${runner}`)
      expect(at).toBeGreaterThan(0)
      expect(src.lastIndexOf('budget.check(orgId)', at)).toBeGreaterThan(src.lastIndexOf('async execute(', at))
      expect(src.indexOf('budget.record(orgId', at)).toBeGreaterThan(at)
    }
    expect(src).toContain('retryable: true')
  })
})
