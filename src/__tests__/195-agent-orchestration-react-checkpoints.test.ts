import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { runReActLoop, type ToolDef } from '@/services/ai-orchestrator'
import { isProviderApiPath, mockProviderDns } from './provider-test-dns'

mockProviderDns()

const realFetch = globalThis.fetch
let replies: unknown[] = []
let providerCalls = 0

const response = (content: string, toolCalls: unknown[] = []) => ({
  choices: [{ message: { role: 'assistant', content, ...(toolCalls.length ? { tool_calls: toolCalls } : {}) } }],
  usage: { prompt_tokens: 8, completion_tokens: 4, total_tokens: 12 },
})

beforeEach(() => {
  replies = []
  providerCalls = 0
  globalThis.fetch = (async (url: string | URL | Request) => {
    const target = url instanceof Request ? url.url : url
    if (!isProviderApiPath(target, '/v1/chat/completions')) return realFetch(url)
    providerCalls += 1
    const next = replies.shift()
    if (!next) throw new Error('Unexpected provider request')
    return new Response(JSON.stringify(next), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
})

afterEach(() => {
  globalThis.fetch = realFetch
})

const config = { provider: 'openai' as const, model: 'gpt-4o-mini', apiKey: 'test-provider-key', maxTokens: 128 }
const readTool: ToolDef = {
  name: 'read_records',
  description: 'Read records',
  parameters: { type: 'object', properties: {}, additionalProperties: false },
  execute: async () => ({ rows: [{ id: 'r1' }] }),
}
const call = (id: string, argumentsJson: string) => ({
  id,
  type: 'function',
  function: { name: 'read_records', arguments: argumentsJson },
})

describe('durable ReAct checkpoints', () => {
  it('persists only safe provider text when a tool call contains credential-shaped arguments', async () => {
    replies = [response('I will read records', [call('call_secret', '{"api_key":"must-not-persist"}')])]
    const checkpoints: Array<{ checkpointKind: string; providerCallState: string; messages: Array<Record<string, unknown>> }> = []
    let thrown: unknown

    try {
      await runReActLoop({
        config, systemPrompt: 'Read only', userMessage: 'Read records', tools: [readTool], maxIterations: 2,
        onCheckpoint: async checkpoint => { checkpoints.push(checkpoint as never) },
      })
    } catch (error) { thrown = error }

    expect((thrown as { code?: string } | undefined)?.code).toBe('AGENT_TOOL_CALL_INVALID')
    expect(providerCalls).toBe(1)
    const responseCheckpoint = checkpoints.find(item => item.checkpointKind === 'after_provider_response')
    expect(responseCheckpoint?.providerCallState).toBe('succeeded')
    expect(responseCheckpoint?.messages.at(-1)?.tool_calls).toBeUndefined()
    expect(JSON.stringify(checkpoints)).not.toContain('must-not-persist')
  })

  it('resumes after a persisted tool observation without executing that read tool twice', async () => {
    replies = [
      response('Read records', [call('call_once', '{}')]),
      response('There is one record.'),
    ]
    let toolExecutions = 0
    const onceTool: ToolDef = { ...readTool, execute: async () => { toolExecutions += 1; return { rows: [{ id: 'r1' }] } } }
    let safeCheckpoint: Parameters<NonNullable<Parameters<typeof runReActLoop>[0]['onCheckpoint']>>[0] | undefined

    try {
      await runReActLoop({
        config, systemPrompt: 'Read only', userMessage: 'Read records', tools: [onceTool], maxIterations: 3,
        onCheckpoint: async checkpoint => {
          if (checkpoint.checkpointKind === 'after_tool_result') {
            safeCheckpoint = checkpoint
            throw new Error('simulated worker loss after durable checkpoint')
          }
        },
      })
    } catch { /* simulated worker loss after the checkpoint has committed */ }

    expect(safeCheckpoint).toBeDefined()
    expect(toolExecutions).toBe(1)
    const resumed = await runReActLoop({
      config, systemPrompt: 'Read only', userMessage: 'Read records', tools: [onceTool], maxIterations: 3,
      initialMessages: safeCheckpoint!.messages,
      initialUsage: safeCheckpoint!.usage,
    })
    expect(resumed.finalAnswer).toBe('There is one record.')
    expect(resumed.toolCalls).toHaveLength(1)
    expect(toolExecutions).toBe(1)
    expect(providerCalls).toBe(2)
  })
})
