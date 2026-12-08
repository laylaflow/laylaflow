/**
 * §17 Test 6: Agent Iteration Limit
 * Verifies that the ReAct loop throws AGENT_MAX_ITERATIONS
 * when the LLM keeps requesting tool calls beyond the limit.
 */
import { describe, it, expect, afterEach } from 'bun:test'
import { runReActLoop, AGENT_MAX_ITERATIONS_ERROR } from '@/services/ai-orchestrator'
import type { LLMConfig } from '@/services/ai-orchestrator'

// Mock fetch to simulate an LLM that always returns tool calls
const originalFetch = globalThis.fetch

// Providers issue a fresh id for every tool call; the loop rejects repeats.
let callCounter = 0

function createAlwaysToolCallMock(toolName: string): typeof fetch {
  return (async () => new Response(JSON.stringify({
    choices: [{
      message: {
        content: 'I need to use the tool again',
        tool_calls: [{
          id: `call_${++callCounter}`,
          type: 'function',
          function: { name: toolName, arguments: '{"x":1}' },
        }],
      },
    }],
    usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 },
  }), { status: 200, headers: { 'Content-Type': 'application/json' } })) as unknown as typeof fetch
}

const mockConfig: LLMConfig = {
  provider: 'openai',
  model: 'gpt-4o',
  apiKey: 'test-key-for-agent-limit',
  temperature: 0,
  maxTokens: 100,
}

describe('Agent Iteration Limit', () => {
  const loopTool = {
    name: 'loop_tool',
    description: 'A tool that always gets called',
    parameters: { type: 'object', properties: { x: { type: 'number' } } },
    execute: async () => ({ result: 'ok' }),
  }

  afterEach(() => {
    globalThis.fetch = originalFetch
  })

  it('stops after maxIterations and throws AGENT_MAX_ITERATIONS', async () => {
    globalThis.fetch = createAlwaysToolCallMock('loop_tool')

    try {
      await runReActLoop({
        config: mockConfig,
        systemPrompt: 'You must always use the loop_tool',
        userMessage: 'Run the tool',
        maxIterations: 3,
        tools: [loopTool],
      })
      expect.unreachable('Should have thrown')
    } catch (err) {
      expect((err as Error).message).toContain('maximum iterations')
      expect((err as Error & { code: string }).code).toBe(AGENT_MAX_ITERATIONS_ERROR)
    }
  })

  it('succeeds when LLM returns text without tool calls', async () => {
    globalThis.fetch = (async () => new Response(JSON.stringify({
      choices: [{
        message: {
          content: 'Here is the final answer',
          tool_calls: [],
        },
      }],
      usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })) as unknown as typeof fetch

    const result = await runReActLoop({
      config: mockConfig,
      systemPrompt: 'Answer directly',
      userMessage: 'Hello',
      maxIterations: 3,
    })

    expect(result.finalAnswer).toBe('Here is the final answer')
    expect(result.iterations).toHaveLength(1) // Only the final answer iteration
  })

  it('respects maxIterations=1 for immediate tool-call responses', async () => {
    globalThis.fetch = createAlwaysToolCallMock('loop_tool')

    try {
      await runReActLoop({
        config: mockConfig,
        systemPrompt: 'Always use the tool',
        userMessage: 'Go',
        maxIterations: 1,
        tools: [loopTool],
      })
      expect.unreachable('Should have thrown after 1 iteration')
    } catch (err) {
      expect((err as Error & { code: string }).code).toBe(AGENT_MAX_ITERATIONS_ERROR)
    }
  })
})
