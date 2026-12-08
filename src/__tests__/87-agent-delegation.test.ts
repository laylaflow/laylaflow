import { describe, expect, test } from 'bun:test'
import { formatEvalReport, runEvalSuite } from '@/services/agent-eval'
import { AGENT_DELEGATION_SCENARIOS } from '@/services/agent-eval-delegation-scenarios'
import { AGENT_SAFETY_SCENARIOS } from '@/services/agent-eval-scenarios'
import { createDelegationTool, DEFAULT_DELEGATION_LIMITS, DELEGATE_TOOL_NAME, estimateChildTokens, resolveDelegationLimits } from '@/services/agent-delegation'
import { mockProviderDns } from './provider-test-dns'

// Pin the provider hostnames for this file so the evals are deterministic
// even when it runs before any other test registered the provider DNS mock
// (bun keeps the FIRST dns/promises registration for dynamically imported
// modules; when a delegating mock from an earlier file won that race, the
// real resolver handles the lookup instead and the evals still pass with
// network access).
mockProviderDns()

describe('agent delegation safety evals', () => {
  test('every delegation scenario passes', async () => {
    const report = await runEvalSuite(AGENT_DELEGATION_SCENARIOS)
    if (report.failed > 0) console.error(formatEvalReport(report))
    expect(report.failures.map(item => item.id)).toEqual([])
    expect(report.passRate).toBe(1)
  })

  test('delegation and base safety scenario ids do not collide', async () => {
    const report = await runEvalSuite([...AGENT_SAFETY_SCENARIOS, ...AGENT_DELEGATION_SCENARIOS])
    expect(report.failures.map(item => item.id)).toEqual([])
  })
})

describe('delegation limits', () => {
  test('overrides can tighten limits but never loosen them', () => {
    const loose = resolveDelegationLimits({ maxDepth: 99, maxChildrenPerAgent: 99, maxTotalDescendants: 99, childMaxIterations: 99, childMaxTokens: 999_999, childTimeoutMs: 9_999_999, maxTaskChars: 999_999, maxContextChars: 999_999, maxResultChars: 999_999 })
    expect(loose).toEqual({ ...DEFAULT_DELEGATION_LIMITS })
    const tight = resolveDelegationLimits({ maxDepth: 1, childMaxIterations: 1 })
    expect(tight.maxDepth).toBe(1)
    expect(tight.childMaxIterations).toBe(1)
  })

  test('negative and fractional overrides are clamped to safe values', () => {
    const limits = resolveDelegationLimits({ maxDepth: -5, maxChildrenPerAgent: 1.9, childMaxIterations: 0, childTimeoutMs: -1 })
    expect(limits.maxDepth).toBe(0)
    expect(limits.maxChildrenPerAgent).toBe(1)
    expect(limits.childMaxIterations).toBe(1)
    expect(limits.childTimeoutMs).toBe(1)
  })

  test('no delegation tool is created when delegation is switched off or the depth is reached', () => {
    const base = { parentRunId: 'r', config: { provider: 'openai' as const, model: 'gpt-4o-mini', apiKey: 'k' }, grantableTools: [], reserveBudget: async () => true, settleBudget: async () => {} }
    expect(createDelegationTool({ ...base, depth: 0 })?.name).toBe(DELEGATE_TOOL_NAME)
    expect(createDelegationTool({ ...base, depth: 2 })).toBeNull()
    expect(createDelegationTool({ ...base, depth: 0, limits: { maxChildrenPerAgent: 0 } })).toBeNull()
    expect(createDelegationTool({ ...base, depth: 0, limits: { maxDepth: 0 } })).toBeNull()
  })

  test('the child budget estimate covers input plus every permitted iteration', () => {
    const limits = resolveDelegationLimits()
    expect(estimateChildTokens(3000, 0, limits)).toBeGreaterThanOrEqual(limits.childMaxTokens * limits.childMaxIterations + 1000)
    expect(estimateChildTokens(0, 0, limits)).toBeGreaterThan(0)
  })

  test('the delegation tool cannot lend itself', async () => {
    const delegation = createDelegationTool({
      parentRunId: 'r', depth: 0, config: { provider: 'openai', model: 'gpt-4o-mini', apiKey: 'k' },
      grantableTools: [{ name: DELEGATE_TOOL_NAME, description: '', parameters: {}, execute: async () => ({}) }],
      reserveBudget: async () => true, settleBudget: async () => {},
    })!
    const outcome = await delegation.execute({ task: 'x', tools: [DELEGATE_TOOL_NAME] }) as { status: string; code?: string }
    expect(outcome.status).toBe('refused')
    expect(outcome.code).toBe('DELEGATION_TOOL_NOT_GRANTABLE')
  })
})
