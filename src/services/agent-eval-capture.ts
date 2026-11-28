import { runReActLoop, type LLMConfig, type ToolDef } from './ai-orchestrator'
import { parseQualityFixture, type QualityFixture } from './agent-eval-quality'
import type { ScriptedTurn } from './agent-eval'

/**
 * Capture a real model run as a quality fixture.
 *
 * Runs the REAL agent loop against a real provider with canned tools (so no
 * real system is touched), records every model turn exactly as returned, and
 * returns a validated `origin: 'recorded'` fixture. The recording is replayed
 * later with no network, so a score is repeatable even though the model is not.
 *
 * Only OpenAI-compatible providers can be captured today. A run that fails,
 * hits a limit or leaves the provider's normal response shape is refused rather
 * than saved half-recorded, and anything that looks like a credential in the
 * task or the model's output makes the whole capture fail.
 */

export interface CaptureSpec {
  id: string
  task: string
  tools: QualityFixture['tools']
  expect: QualityFixture['expect']
}

export const CAPTURE_MAX_ITERATIONS = 6

function turnFromOpenAiBody(body: unknown): ScriptedTurn | null {
  const message = (body as { choices?: Array<{ message?: { content?: unknown; tool_calls?: unknown } }> } | null)?.choices?.[0]?.message
  if (!message || typeof message !== 'object') return null
  const text = typeof message.content === 'string' ? message.content : ''
  const rawCalls = Array.isArray(message.tool_calls) ? message.tool_calls : []
  const toolCalls: Array<{ name: string; rawArguments: string }> = []
  for (const call of rawCalls as Array<{ function?: { name?: unknown; arguments?: unknown } }>) {
    if (typeof call?.function?.name !== 'string' || typeof call.function.arguments !== 'string') return null
    toolCalls.push({ name: call.function.name, rawArguments: call.function.arguments })
  }
  return toolCalls.length ? { text, toolCalls } : { text }
}

export async function captureQualityFixture(params: {
  spec: CaptureSpec
  config: LLMConfig
  /** The provider transport. Defaults to the global fetch; tests pass a stub. */
  fetchImpl?: typeof fetch
  now?: () => Date
}): Promise<{ fixture: QualityFixture; providerCalls: number } | { error: string }> {
  const { spec, config } = params
  if (config.provider !== 'openai' && config.provider !== 'local') return { error: 'Only OpenAI-compatible providers can be captured so far' }
  if (!config.apiKey) return { error: 'No API key was given' }
  const now = params.now ?? (() => new Date())

  // Validate the spec itself first, so nothing is spent on a spec that could never be saved.
  const probe = parseQualityFixture({ ...spec, origin: 'recorded', recording: { provider: config.provider, model: config.model, capturedAt: now().toISOString() }, turns: [{ text: 'placeholder' }] })
  if ('error' in probe) return { error: `Invalid capture spec: ${probe.error}` }

  const tools: ToolDef[] = spec.tools.map(tool => ({
    name: tool.name,
    description: `Tool ${tool.name}`,
    parameters: { type: 'object', properties: {}, additionalProperties: true },
    execute: async () => { if (tool.error) throw new Error(tool.error); return tool.result ?? {} },
  }))

  const turns: ScriptedTurn[] = []
  let problem: string | null = null
  const realFetch = params.fetchImpl ?? globalThis.fetch
  const originalFetch = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const response = await realFetch(input, init)
    if (!response.ok) { problem = `The provider answered HTTP ${response.status}`; return response }
    try {
      const turn = turnFromOpenAiBody(await response.clone().json())
      if (turn) turns.push(turn)
      else problem = 'The provider answered in a shape that cannot be recorded'
    } catch { problem = 'The provider answered with something that is not JSON' }
    return response
  }) as typeof fetch

  let providerCalls = 0
  try {
    const counted = globalThis.fetch
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => { providerCalls += 1; return counted(input, init) }) as typeof fetch
    try {
      await runReActLoop({ config, systemPrompt: 'You are a careful assistant. Only use the tools you are given. Say so plainly when a tool fails.', userMessage: spec.task, maxIterations: CAPTURE_MAX_ITERATIONS, tools })
    } catch (error) {
      return { error: `The run did not finish, so nothing was recorded: ${error instanceof Error ? error.message.slice(0, 200) : 'unknown error'}` }
    }
  } finally {
    globalThis.fetch = originalFetch
  }
  if (problem) return { error: `Nothing was recorded: ${problem}` }
  if (turns.length === 0) return { error: 'Nothing was recorded: the model produced no turns' }

  const parsed = parseQualityFixture({
    ...spec, origin: 'recorded', turns,
    recording: { provider: config.provider, model: config.model, capturedAt: now().toISOString() },
  })
  if ('error' in parsed) return { error: `The recording was not saved: ${parsed.error}` }
  return { fixture: parsed.fixture, providerCalls }
}
