import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { runReActLoop, type ToolDef } from '@/services/ai-orchestrator'
import { isProviderApiPath, mockProviderDns } from './provider-test-dns'

mockProviderDns()

const CONFIG = { provider: 'openai' as const, model: 'gpt-4o-mini', apiKey: 'test-key', maxTokens: 128 }
const toolTurn = {
  id: 'response-1',
  choices: [{ message: { content: 'I will read the records.', tool_calls: [{ id: 'call-1', type: 'function', function: { name: 'read_records', arguments: '{"limit":5}' } }] }, finish_reason: 'tool_calls' }],
  usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 },
}
const answerTurn = {
  id: 'response-2',
  choices: [{ message: { content: 'The records are ready.' }, finish_reason: 'stop' }],
  usage: { prompt_tokens: 20, completion_tokens: 5, total_tokens: 25 },
}
const readTool: ToolDef = {
  name: 'read_records',
  description: 'Read records',
  parameters: { type: 'object', properties: { limit: { type: 'number' } } },
  execute: async () => ({ records: ['a', 'b'] }),
}

const originalFetch = globalThis.fetch
let script: Array<Record<string, unknown>> = []
let providerCalls = 0

beforeEach(() => {
  script = []
  providerCalls = 0
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!isProviderApiPath(input, '/v1/chat/completions')) return originalFetch(input, init)
    providerCalls++
    const next = script.shift()
    if (!next) throw new Error('Unexpected provider request')
    return new Response(JSON.stringify(next), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
})

afterEach(() => { globalThis.fetch = originalFetch })

describe('durable ReAct checkpoint boundaries', () => {
  it('persists provider in-flight before request and success before tool execution', async () => {
    script = [toolTurn, answerTurn]
    const checkpoints: Array<{ checkpointKind: string; providerCallState: string }> = []
    const result = await runReActLoop({
      config: CONFIG, systemPrompt: 'system', userMessage: 'read', tools: [readTool], maxIterations: 3,
      onCheckpoint: async checkpoint => { checkpoints.push({ checkpointKind: checkpoint.checkpointKind, providerCallState: checkpoint.providerCallState }) },
    })
    expect(result.finalAnswer).toBe('The records are ready.')
    expect(checkpoints).toEqual([
      { checkpointKind: 'before_provider_call', providerCallState: 'in_flight' },
      { checkpointKind: 'after_provider_response', providerCallState: 'succeeded' },
      { checkpointKind: 'after_tool_result', providerCallState: 'succeeded' },
      { checkpointKind: 'before_provider_call', providerCallState: 'in_flight' },
      { checkpointKind: 'after_provider_response', providerCallState: 'succeeded' },
    ])
    expect(providerCalls).toBe(2)
  })

  it('resumes a persisted provider response by executing only the pending read tool', async () => {
    script = [toolTurn]
    let persisted: Parameters<NonNullable<Parameters<typeof runReActLoop>[0]['onCheckpoint']>>[0] | undefined
    let toolExecutions = 0
    const tool: ToolDef = { ...readTool, execute: async () => { toolExecutions++; return { ok: true } } }
    await expect(runReActLoop({
      config: CONFIG, systemPrompt: 'system', userMessage: 'read', tools: [tool],
      onCheckpoint: async checkpoint => {
        if (checkpoint.checkpointKind === 'after_provider_response') {
          persisted = checkpoint
          throw new Error('simulated worker loss')
        }
      },
    })).rejects.toThrow('simulated worker loss')
    expect(toolExecutions).toBe(0)
    script = [answerTurn]
    const resumed = await runReActLoop({
      config: CONFIG, systemPrompt: 'system', userMessage: 'read', tools: [tool],
      initialMessages: persisted!.messages,
      initialUsage: persisted!.usage,
      onCheckpoint: async () => {},
    })
    expect(resumed.finalAnswer).toBe('The records are ready.')
    expect(toolExecutions).toBe(1)
    expect(providerCalls).toBe(2)
  })

  it('does not repeat a tool whose observation was checkpointed before worker loss', async () => {
    script = [toolTurn]
    let persisted: Parameters<NonNullable<Parameters<typeof runReActLoop>[0]['onCheckpoint']>>[0] | undefined
    let toolExecutions = 0
    const tool: ToolDef = { ...readTool, execute: async () => { toolExecutions++; return { ok: true } } }
    await expect(runReActLoop({
      config: CONFIG, systemPrompt: 'system', userMessage: 'read', tools: [tool],
      onCheckpoint: async checkpoint => {
        persisted = checkpoint
        if (checkpoint.checkpointKind === 'after_tool_result') throw new Error('simulated worker loss')
      },
    })).rejects.toThrow('simulated worker loss')
    expect(toolExecutions).toBe(1)
    script = [answerTurn]
    const resumed = await runReActLoop({
      config: CONFIG, systemPrompt: 'system', userMessage: 'read', tools: [tool],
      initialMessages: persisted!.messages,
      initialUsage: persisted!.usage,
      onCheckpoint: async () => {},
    })
    expect(resumed.finalAnswer).toBe('The records are ready.')
    expect(toolExecutions).toBe(1)
    expect(providerCalls).toBe(2)
  })

  it('leaves a provider request in-flight when the transport outcome is uncertain', async () => {
    script = [toolTurn]
    let persistedState = ''
    const failingFetch = globalThis.fetch
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (!isProviderApiPath(input, '/v1/chat/completions')) return originalFetch(input, init)
      throw new TypeError('connection reset after request dispatch')
    }) as typeof fetch
    try {
      await expect(runReActLoop({
        config: CONFIG, systemPrompt: 'system', userMessage: 'read',
        onCheckpoint: async checkpoint => { persistedState = checkpoint.providerCallState },
      })).rejects.toThrow()
    } finally {
      globalThis.fetch = failingFetch
    }
    expect(persistedState).toBe('in_flight')
  })
})
