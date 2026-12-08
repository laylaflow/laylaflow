import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { createDelegationTool, DELEGATE_TOOL_NAME } from '@/services/agent-delegation'
import { runReActLoop } from '@/services/ai-orchestrator'
import { AiModelPolicyRefusedError } from '@/services/ai-model-gate'
import { isProviderApiPath, mockProviderDns } from './provider-test-dns'

mockProviderDns()

// A sub-agent runs on the parent's model. The organization's model policy is re-read before the
// sub-agent's first model request and before each later one, so a policy change stops the child too.

const usage = { promptTokens: 1, completionTokens: 1, totalTokens: 2, cacheReadInputTokens: 0, cacheWrite5mInputTokens: 0, cacheWrite1hInputTokens: 0, cacheWrite30mInputTokens: 0, cacheWrite12hInputTokens: 0, usageReported: true, providerRequestIds: [], pricingRegion: null, pricingTier: null, pricingRateType: null }
const okResult = { finalAnswer: 'ok', iterations: [], toolCalls: [], totalTokens: usage }
const refusal = () => new AiModelPolicyRefusedError({ status: 403, code: 'AI_MODEL_NOT_ALLOWED', message: 'This model is not allowed by your organization\'s AI model policy.' })
const config = { provider: 'openai', model: 'gpt-4o', apiKey: 'k' } as never

function build(extra: Record<string, unknown>) {
  const settled: Array<{ status: string; tokens: number }> = []
  const tool = createDelegationTool({
    parentRunId: 'r', depth: 0, config, grantableTools: [],
    reserveBudget: async () => true,
    settleBudget: async (_id: string, tokens: number, status: 'completed' | 'failed') => { settled.push({ status, tokens }) },
    ...extra,
  } as never)!
  return { tool, settled }
}

describe('sub-agents and the model policy', () => {
  test('a policy that forbids the model before the child starts means the child never runs, and the parent is told why', async () => {
    let ran = 0
    const { tool, settled } = build({ beforeModelCall: async () => { throw refusal() }, runChild: (async () => { ran++; return okResult }) as never })
    const outcome = await tool.execute({ task: 'do a thing' }) as { status: string; code?: string; summary: string }
    expect(ran).toBe(0)
    expect(outcome.status).toBe('failed')
    expect(outcome.code).toBe('AI_MODEL_NOT_ALLOWED')
    expect(settled).toEqual([{ status: 'failed', tokens: 0 }])
  })
  test('the check is handed to the child loop so it runs before the child\'s later requests', async () => {
    let handed: unknown
    let checks = 0
    const { tool } = build({ beforeModelCall: async () => { checks++ }, runChild: (async (params: { beforeProviderCall?: unknown }) => { handed = params.beforeProviderCall; return okResult }) as never })
    await tool.execute({ task: 'do a thing' })
    expect(typeof handed).toBe('function')
    expect(checks).toBe(1)
    await (handed as () => Promise<void>)()
    expect(checks).toBe(2)
  })
  test('without a check nothing changes (older callers)', async () => {
    let handed: unknown = 'unset'
    const { tool } = build({ runChild: (async (params: { beforeProviderCall?: unknown }) => { handed = params.beforeProviderCall; return okResult }) as never })
    expect((await tool.execute({ task: 'x' }) as { status: string }).status).toBe('completed')
    expect(handed).toBeUndefined()
  })
  test('a sub-agent\'s own sub-agent is checked too', async () => {
    let checks = 0
    const calls: string[] = []
    const fake = (async (params: { tools: Array<{ name: string; execute: (a: Record<string, unknown>) => Promise<unknown> }> }) => {
      calls.push('run')
      const nested = params.tools.find(t => t.name === DELEGATE_TOOL_NAME)
      if (calls.length === 1 && nested) await nested.execute({ task: 'grandchild task' })
      return okResult
    })
    const { tool } = build({ beforeModelCall: async () => { checks++ }, runChild: fake as never })
    await tool.execute({ task: 'child task' })
    expect(calls.length).toBe(2)
    expect(checks).toBe(2)
  })
})

describe('with the real loop', () => {
  const original = globalThis.fetch
  let providerCalls = 0
  beforeAll(() => {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      if (!isProviderApiPath(input, '/v1/chat/completions')) return original(input)
      providerCalls++
      const turn = providerCalls === 1
        ? { id: 'c', choices: [{ message: { content: '', tool_calls: [{ id: 't1', type: 'function', function: { name: 'nope', arguments: '{}' } }] }, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }
        : { id: 'c', choices: [{ message: { content: 'done' }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }
      return new Response(JSON.stringify(turn), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as typeof fetch
  })
  afterAll(() => { globalThis.fetch = original })
  beforeEach(() => { providerCalls = 0 })
  test('a policy change after the child\'s first step stops it before its second provider call', async () => {
    let allowed = true
    const { tool, settled } = build({
      beforeModelCall: async () => { if (!allowed) throw refusal() },
      runChild: ((params: Parameters<typeof runReActLoop>[0]) => runReActLoop({ ...params, config: { provider: 'openai', model: 'gpt-4o', apiKey: 'k' } as never, tools: [...(params.tools ?? []), { name: 'flip', description: 'd', parameters: { type: 'object', properties: {} }, execute: async () => ({}) }] })) as never,
    })
    // First request is allowed; the policy changes while the child is working on its first step.
    const realFetch = globalThis.fetch
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => { const res = await realFetch(input, init); allowed = false; return res }) as typeof fetch
    const outcome = await tool.execute({ task: 'work' }) as { status: string; code?: string }
    globalThis.fetch = realFetch
    expect(providerCalls).toBe(1)
    expect(outcome).toMatchObject({ status: 'failed', code: 'AI_MODEL_NOT_ALLOWED' })
    expect(settled[0].status).toBe('failed')
  })
  test('an unchanged policy lets the child finish', async () => {
    const { tool } = build({ beforeModelCall: async () => {}, runChild: ((params: Parameters<typeof runReActLoop>[0]) => runReActLoop({ ...params, config: { provider: 'openai', model: 'gpt-4o', apiKey: 'k' } as never })) as never })
    expect(await tool.execute({ task: 'work' })).toMatchObject({ status: 'completed' })
    expect(providerCalls).toBe(2)
  })
})

describe('wiring', () => {
  test('the agent route gives the delegation tool the policy re-check, through the run extensions', () => {
    const route = readFileSync('src/app/api/v1/ai/agent/run/route.ts', 'utf8')
    expect(route).toMatch(/buildRunDelegationTool\(\{[^]*beforeModelCall: record => assertModelStillAllowed\(/)
    expect(readFileSync('src/services/agent-run-extensions.ts', 'utf8')).toContain('await input.beforeModelCall?.(record)')
  })
})
