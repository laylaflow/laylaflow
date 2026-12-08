// Agent loop guard: identical or ping-ponging tool calls are refused, then the run is stopped.
import { describe, expect, it, afterEach } from 'bun:test'
import {
  AGENT_LOOP_DETECTED_ERROR,
  LOOP_STOP_AT,
  LOOP_WARN_AT,
  createAgentLoopGuard,
  loopWarningObservation,
  toolCallSignature,
} from '@/services/agent-loop-guard'
import { runReActLoop } from '@/services/ai-orchestrator'
import type { LLMConfig } from '@/services/ai-orchestrator'

describe('toolCallSignature', () => {
  it('ignores argument key order', () => {
    expect(toolCallSignature('t', '{"a":1,"b":{"y":2,"x":1}}')).toBe(toolCallSignature('t', '{"b":{"x":1,"y":2},"a":1}'))
  })
  it('separates different tools and different arguments', () => {
    expect(toolCallSignature('a', '{"x":1}')).not.toBe(toolCallSignature('b', '{"x":1}'))
    expect(toolCallSignature('a', '{"x":1}')).not.toBe(toolCallSignature('a', '{"x":2}'))
  })
  it('falls back to raw text for unparseable arguments', () => {
    expect(toolCallSignature('a', 'not json')).toBe(toolCallSignature('a', 'not json'))
  })
})

describe('createAgentLoopGuard', () => {
  it('allows the first two identical calls, warns at the third, stops at the fifth', () => {
    const guard = createAgentLoopGuard()
    const verdicts = Array.from({ length: LOOP_STOP_AT }, () => guard.record('read', '{"id":"7"}'))
    expect(verdicts.slice(0, LOOP_WARN_AT - 1)).toEqual(['ok', 'ok'])
    expect(verdicts[LOOP_WARN_AT - 1]).toBe('warn')
    expect(verdicts[LOOP_STOP_AT - 1]).toBe('stop')
  })

  it('does not penalise different arguments', () => {
    const guard = createAgentLoopGuard()
    for (let i = 0; i < 12; i += 1) expect(guard.record('read', JSON.stringify({ id: i }))).toBe('ok')
  })

  it('alternating between two calls is caught through the repeat count', () => {
    const guard = createAgentLoopGuard()
    const out = ['A', 'B', 'A', 'B', 'A', 'B'].map((id) => guard.record('read', JSON.stringify({ id })))
    expect(out).toEqual(['ok', 'ok', 'ok', 'ok', 'warn', 'warn'])
  })

  it('counts calls per signature', () => {
    const guard = createAgentLoopGuard()
    guard.record('read', '{"a":1}')
    guard.record('read', '{"a":1}')
    expect(guard.count('read', '{"a":1}')).toBe(2)
    expect(guard.count('read', '{"a":2}')).toBe(0)
  })

  it('the warning observation names the tool and tells the model what to do', () => {
    const text = loopWarningObservation('read_orders')
    expect(text).toContain("'read_orders'")
    expect(text).toContain('Do not repeat it')
  })
})

describe('runReActLoop integration', () => {
  const originalFetch = globalThis.fetch
  let callCounter = 0
  afterEach(() => { globalThis.fetch = originalFetch })

  const config: LLMConfig = { provider: 'openai', model: 'gpt-4o', apiKey: 'test-key-loop-guard', temperature: 0, maxTokens: 100 }

  function stuckModel(): typeof fetch {
    return (async () => new Response(JSON.stringify({
      choices: [{ message: { content: 'again', tool_calls: [{ id: `loop_${++callCounter}`, type: 'function', function: { name: 'lookup', arguments: '{"q":"same"}' } }] } }],
      usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })) as unknown as typeof fetch
  }

  it('executes only the first two identical calls, then stops the run with AGENT_LOOP_DETECTED', async () => {
    globalThis.fetch = stuckModel()
    let executed = 0
    const tool = { name: 'lookup', description: 'x', parameters: { type: 'object', properties: { q: { type: 'string' } } }, execute: async () => { executed += 1; return { ok: true } } }
    let thrown: (Error & { code?: string }) | null = null
    try {
      await runReActLoop({ config, systemPrompt: 's', userMessage: 'u', maxIterations: 10, tools: [tool] })
    } catch (error) {
      thrown = error as Error & { code?: string }
    }
    expect(thrown).not.toBeNull()
    expect(thrown!.code).toBe(AGENT_LOOP_DETECTED_ERROR)
    expect(executed).toBe(LOOP_WARN_AT - 1)
  })

  it('a run with varied calls is unaffected', async () => {
    let step = 0
    globalThis.fetch = (async () => {
      step += 1
      const body = step <= 4
        ? { choices: [{ message: { content: 'go', tool_calls: [{ id: `v_${++callCounter}`, type: 'function', function: { name: 'lookup', arguments: JSON.stringify({ q: `item${step}` }) } }] } }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }
        : { choices: [{ message: { content: 'final answer' } }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }
      return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }) as unknown as typeof fetch
    let executed = 0
    const tool = { name: 'lookup', description: 'x', parameters: { type: 'object', properties: { q: { type: 'string' } } }, execute: async () => { executed += 1; return { ok: true } } }
    const result = await runReActLoop({ config, systemPrompt: 's', userMessage: 'u', maxIterations: 10, tools: [tool] })
    expect(result.finalAnswer).toBe('final answer')
    expect(executed).toBe(4)
  })
})
