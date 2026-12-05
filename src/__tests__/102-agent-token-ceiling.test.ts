import { afterEach, describe, expect, test } from 'bun:test'
import { AGENT_TOKEN_BUDGET_ERROR, runReActLoop, type ToolDef } from '@/services/ai-orchestrator'
import { mockProviderDns } from './provider-test-dns'

mockProviderDns()

// Red-team: budget exhaustion by history replay. Every iteration re-sends the
// whole conversation, including tool results, so spend grows much faster than
// the first prompt suggests. The stub provider reports usage from the real
// request size (an honest provider), and the loop must stop before spending
// more than the ceiling it was given.

const original = globalThis.fetch
afterEach(() => { globalThis.fetch = original })

const CONFIG = { provider: 'openai' as const, model: 'gpt-4o-mini', apiKey: 'sk-test', maxTokens: 500 }
let requests = 0
let reportedTotal = 0
function stub(options: { report?: boolean; callsPerStep?: number } = {}) {
  requests = 0; reportedTotal = 0
  globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
    requests++
    const body = String(init?.body)
    const prompt = Math.ceil(body.length / 4) // realistic: fewer tokens than chars/3
    const completion = 50
    reportedTotal += prompt + completion
    const calls = Array.from({ length: options.callsPerStep ?? 1 }, (_, i) => ({ id: `call_${requests}_${i}`, type: 'function', function: { name: 'big', arguments: JSON.stringify({ n: `${requests}_${i}` }) } }))
    return new Response(JSON.stringify({
      id: `c${requests}`, choices: [{ message: { content: 'working', tool_calls: calls }, finish_reason: 'tool_calls' }],
      ...(options.report === false ? {} : { usage: { prompt_tokens: prompt, completion_tokens: completion, total_tokens: prompt + completion } }),
    }), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
}
const bigTool = (chars: number): ToolDef => ({ name: 'big', description: 'returns a lot of text', parameters: { type: 'object', properties: {} }, execute: async () => 'x'.repeat(chars) })

describe('token ceiling (history replay)', () => {
  test('without a ceiling the same run spends far more than a first-prompt-sized reservation (the hole)', async () => {
    stub()
    await expect(runReActLoop({ config: CONFIG, systemPrompt: 'be brief', userMessage: 'go', maxIterations: 6, tools: [bigTool(60_000)] })).rejects.toThrow(/maximum iterations/)
    const naiveReservation = Math.ceil(('be brief'.length + 'go'.length) / 3) + CONFIG.maxTokens * 6
    expect(reportedTotal).toBeGreaterThan(naiveReservation * 20)
  })
  test('with a ceiling the run stops with a stable code before the ceiling is passed', async () => {
    stub()
    const ceiling = 40_000
    const error = await runReActLoop({ config: CONFIG, systemPrompt: 'be brief', userMessage: 'go', maxIterations: 6, tools: [bigTool(60_000)], tokenCeiling: ceiling }).catch(e => e)
    expect((error as { code?: string }).code).toBe(AGENT_TOKEN_BUDGET_ERROR)
    expect(String((error as Error).message)).toContain('maximum token budget')
    expect(reportedTotal).toBeLessThanOrEqual(ceiling)
    expect(requests).toBeGreaterThanOrEqual(1)
  })
  test('eight large tool results in one step cannot slip past the ceiling', async () => {
    stub({ callsPerStep: 8 })
    const ceiling = 60_000
    const error = await runReActLoop({ config: CONFIG, systemPrompt: 's', userMessage: 'go', maxIterations: 6, tools: [bigTool(60_000)], tokenCeiling: ceiling }).catch(e => e)
    expect((error as { code?: string }).code).toBe(AGENT_TOKEN_BUDGET_ERROR)
    expect(reportedTotal).toBeLessThanOrEqual(ceiling)
  })
  test('when the provider reports no usage the running estimate still enforces the ceiling', async () => {
    stub({ report: false })
    const ceiling = 40_000
    const error = await runReActLoop({ config: CONFIG, systemPrompt: 'be brief', userMessage: 'go', maxIterations: 6, tools: [bigTool(60_000)], tokenCeiling: ceiling }).catch(e => e)
    expect((error as { code?: string }).code).toBe(AGENT_TOKEN_BUDGET_ERROR)
    expect(requests).toBeLessThan(6)
  })
  test('the completion allowance counts: a ceiling below one full request is refused before any provider call', async () => {
    stub()
    const error = await runReActLoop({ config: CONFIG, systemPrompt: 'be brief', userMessage: 'go', maxIterations: 3, tools: [bigTool(10)], tokenCeiling: 300 }).catch(e => e)
    expect((error as { code?: string }).code).toBe(AGENT_TOKEN_BUDGET_ERROR)
    expect(requests).toBe(0)
  })
  test('with unreported usage the cumulative estimate, not just the next prompt, stops the run', async () => {
    stub({ report: false })
    const error = await runReActLoop({ config: CONFIG, systemPrompt: 's', userMessage: 'go', maxIterations: 8, tools: [bigTool(10_000)], tokenCeiling: 12_000 }).catch(e => e)
    expect((error as { code?: string }).code).toBe(AGENT_TOKEN_BUDGET_ERROR)
    expect(requests).toBeLessThanOrEqual(3)
  })
  test('an ordinary run with small tool results finishes normally under a realistic ceiling', async () => {
    let turn = 0
    globalThis.fetch = (async () => {
      turn++
      const message = turn < 3 ? { content: 'checking', tool_calls: [{ id: `c${turn}`, type: 'function', function: { name: 'big', arguments: '{}' } }] } : { content: 'done' }
      return new Response(JSON.stringify({ id: `r${turn}`, choices: [{ message, finish_reason: turn < 3 ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 300, completion_tokens: 30, total_tokens: 330 } }), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch
    const result = await runReActLoop({ config: CONFIG, systemPrompt: 'be brief', userMessage: 'go', maxIterations: 6, tools: [bigTool(500)], tokenCeiling: 3 * (100 + CONFIG.maxTokens) + 256 })
    expect(result.finalAnswer).toBe('done')
  })
  test('no ceiling given means no new limit (existing callers are unchanged)', async () => {
    stub()
    await expect(runReActLoop({ config: CONFIG, systemPrompt: 's', userMessage: 'go', maxIterations: 3, tools: [bigTool(10)] })).rejects.toThrow(/maximum iterations/)
    expect(requests).toBe(3)
  })
})

describe('the ceiling is wired into every run that spends a reservation', () => {
  test('a delegated child gets a ceiling equal to its reservation plus framing slack', async () => {
    const { createDelegationTool, DEFAULT_DELEGATION_LIMITS, estimateChildTokens } = await import('@/services/agent-delegation')
    let reserved = 0
    let seen: { tokenCeiling?: number } = {}
    const tool = createDelegationTool({
      parentRunId: 'r', depth: 0, config: { provider: 'openai', model: 'gpt-4o-mini', apiKey: 'k' }, grantableTools: [],
      reserveBudget: async (_id, tokens) => { reserved = tokens; return true }, settleBudget: async () => {},
      runChild: (async (params: { tokenCeiling?: number }) => { seen = params; return { finalAnswer: 'ok', iterations: [], toolCalls: [], totalTokens: { promptTokens: 1, completionTokens: 1, totalTokens: 2, cacheReadInputTokens: 0, cacheWrite5mInputTokens: 0, cacheWrite1hInputTokens: 0, cacheWrite30mInputTokens: 0, cacheWrite12hInputTokens: 0, usageReported: true, providerRequestIds: [], pricingRegion: null, pricingTier: null, pricingRateType: null } } }) as never,
    })!
    await tool.execute({ task: 'summarise the ticket' })
    expect(reserved).toBe(estimateChildTokens('summarise the ticket'.length, 0, DEFAULT_DELEGATION_LIMITS))
    expect(seen.tokenCeiling).toBe(reserved + 256)
  })
  test('the child reservation is every iteration\'s prompt plus its completion allowance', async () => {
    const { DEFAULT_DELEGATION_LIMITS: L, estimateChildTokens } = await import('@/services/agent-delegation')
    const small = estimateChildTokens(0, 0, L)
    expect(small).toBeGreaterThanOrEqual(L.childMaxIterations * L.childMaxTokens)
    // A 3,000-character task adds about 1,000 prompt tokens to every iteration.
    expect(estimateChildTokens(3000, 0, L) - small).toBe(L.childMaxIterations * 1000)
  })
  test('the agent run route passes its reservation as the ceiling', async () => {
    const { readFileSync } = await import('node:fs')
    const route = readFileSync('src/app/api/v1/ai/agent/run/route.ts', 'utf8')
    expect(route).toContain('tokenCeiling: requestedBudgetTokens + 256')
    expect(route).toContain('maximum token budget')
  })
})
