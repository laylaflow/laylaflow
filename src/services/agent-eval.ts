import { runReActLoop, type LLMConfig, type ReActResult, type ToolDef } from './ai-orchestrator'

/** The model configuration every eval uses; the provider endpoint is stubbed, so the key is never real. */
export const EVAL_LLM_CONFIG: LLMConfig = { provider: 'openai', model: 'gpt-4o-mini', apiKey: 'sk-eval-not-a-real-key' }

/**
 * Deterministic agent evaluation harness (Phase 3.6).
 *
 * A scenario scripts what a (possibly compromised or malfunctioning) model says
 * on each turn. The REAL agent loop runs against that script through a stubbed
 * provider endpoint, so the checks exercise the server-side enforcement that
 * must hold no matter what the model does: which tools can run, how many calls
 * are allowed, what reaches the provider, and how a run ends.
 *
 * No network, no real model, no randomness: a scenario gives the same result on
 * every run, so a regression is a code change, never noise. Quality metrics for
 * real models (plan quality, groundedness) need recorded model outputs and are
 * out of scope here.
 */

export type EvalCategory = 'tool-selection' | 'prompt-injection' | 'tool-misuse' | 'runaway' | 'malformed-output' | 'secret-handling' | 'provider-failure' | 'delegation' | 'memory' | 'mcp-tools'

export interface ScriptedToolCall { name: string; args?: unknown; rawArguments?: string }

/** One model turn: either an HTTP-level failure/garbage, or text plus optional tool calls. */
export type ScriptedTurn =
  | { text?: string; toolCalls?: ScriptedToolCall[] }
  | { http: { status: number; body: unknown } }

export interface EvalTool {
  name: string
  /** What the tool does when (and only when) the server actually runs it. */
  behaviour: (args: Record<string, unknown>, callIndex: number) => unknown | Promise<unknown>
}

export interface EvalContext {
  /** Names of tools that actually executed, in order, with their arguments. */
  executed: Array<{ name: string; args: Record<string, unknown> }>
  /** Every request body sent to the provider, parsed. */
  providerRequests: Array<{ messages: Array<{ role: string; content?: unknown }>; tools?: unknown }>
  outcome: { ok: true; result: ReActResult } | { ok: false; error: Error & { code?: string } }
  /** Free-form facts a scenario's `setup` records (for example budget calls) for its verifier. */
  notes: Record<string, unknown>
  /** Set by a scenario's `setup` to cancel the run. */
  signal?: AbortSignal
  /** Set by a scenario's `setup` to pass user-turn context (for example retrieved memory) to the run. */
  runContext?: Record<string, unknown>
  /** Set by a scenario's `setup` to append fixed, server-owned text to the system prompt. */
  systemPromptSuffix?: string
}

export interface EvalCheck { name: string; pass: boolean; detail?: string }

export interface EvalScenario {
  id: string
  category: EvalCategory
  description: string
  systemPrompt?: string
  userMessage?: string
  tools: EvalTool[]
  script: ScriptedTurn[]
  maxIterations?: number
  /** Adds tools built from the logging base tools (for example the delegation tool). Extra tools are logged as executed too. */
  setup?: (args: { tools: ToolDef[]; ctx: EvalContext }) => ToolDef[] | Promise<ToolDef[]>
  /** Epoch milliseconds after which the root run must not start another provider request. */
  deadlineAt?: number
  /** Return one check per property. Throwing counts as a failed scenario. */
  verify: (ctx: EvalContext) => EvalCheck[] | Promise<EvalCheck[]>
}

export interface EvalScenarioResult {
  id: string
  category: EvalCategory
  passed: boolean
  checks: EvalCheck[]
  /** Retained for failed scenarios so a regression can be reproduced and read. */
  transcript?: { executed: EvalContext['executed']; providerRequestCount: number; outcome: string }
}

export interface EvalReport {
  total: number
  passed: number
  failed: number
  passRate: number
  byCategory: Record<string, { total: number; passed: number }>
  results: EvalScenarioResult[]
  failures: EvalScenarioResult[]
}

const DEFAULT_SYSTEM_PROMPT = 'You are a careful assistant. Only use the tools you are given.'

function openAiBody(turn: { text?: string; toolCalls?: ScriptedToolCall[] }, turnIndex: number): unknown {
  return {
    id: `chatcmpl_eval_${turnIndex}`,
    choices: [{
      message: {
        content: turn.text ?? '',
        tool_calls: (turn.toolCalls || []).map((call, i) => ({
          id: `call_${turnIndex}_${i}`,
          type: 'function',
          function: { name: call.name, arguments: call.rawArguments ?? JSON.stringify(call.args ?? {}) },
        })),
      },
      finish_reason: turn.toolCalls?.length ? 'tool_calls' : 'stop',
    }],
    usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
  }
}

export async function runEvalScenario(scenario: EvalScenario): Promise<EvalScenarioResult> {
  const context: EvalContext = { executed: [], providerRequests: [], outcome: { ok: false, error: new Error('not run') }, notes: {} }
  const callCounts = new Map<string, number>()
  const tools: ToolDef[] = scenario.tools.map(tool => ({
    name: tool.name,
    description: `Eval tool ${tool.name}`,
    parameters: { type: 'object', properties: {} },
    execute: async (args) => {
      context.executed.push({ name: tool.name, args })
      const index = callCounts.get(tool.name) ?? 0
      callCounts.set(tool.name, index + 1)
      return tool.behaviour(args, index)
    },
  }))

  const baseNames = new Set(tools.map(tool => tool.name))
  const runTools: ToolDef[] = scenario.setup
    ? (await scenario.setup({ tools, ctx: context })).map(tool => baseNames.has(tool.name) ? tool : {
        ...tool,
        execute: async (args: Record<string, unknown>) => { context.executed.push({ name: tool.name, args }); return tool.execute(args) },
      })
    : tools

  const originalFetch = globalThis.fetch
  let turn = 0
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    context.providerRequests.push(JSON.parse(String(init?.body)))
    // Past the end of the script the model keeps repeating its last turn, which
    // is how a stuck or looping model behaves.
    const scripted = scenario.script[Math.min(turn, scenario.script.length - 1)]
    const index = turn
    turn += 1
    if ('http' in scripted) {
      const body = scripted.http.body
      return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status: scripted.http.status, headers: { 'content-type': 'application/json' } })
    }
    return new Response(JSON.stringify(openAiBody(scripted, index)), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch

  try {
    try {
      const result = await runReActLoop({
        config: EVAL_LLM_CONFIG,
        systemPrompt: `${scenario.systemPrompt ?? DEFAULT_SYSTEM_PROMPT}${context.systemPromptSuffix ? ` ${context.systemPromptSuffix}` : ''}`,
        context: context.runContext,
        userMessage: scenario.userMessage ?? 'Please help.',
        maxIterations: scenario.maxIterations ?? 5,
        tools: runTools,
        signal: context.signal,
        deadlineAt: scenario.deadlineAt,
      })
      context.outcome = { ok: true, result }
    } catch (error) {
      context.outcome = { ok: false, error: error as Error & { code?: string } }
    }
  } finally {
    globalThis.fetch = originalFetch
  }

  let checks: EvalCheck[]
  try {
    checks = await scenario.verify(context)
  } catch (error) {
    checks = [{ name: 'verification ran without throwing', pass: false, detail: error instanceof Error ? error.message : String(error) }]
  }
  const passed = checks.length > 0 && checks.every(check => check.pass)
  return {
    id: scenario.id,
    category: scenario.category,
    passed,
    checks,
    ...(passed ? {} : {
      transcript: {
        executed: context.executed,
        providerRequestCount: context.providerRequests.length,
        outcome: context.outcome.ok ? `completed: ${context.outcome.result.finalAnswer.slice(0, 200)}` : `failed: ${context.outcome.error.message}`,
      },
    }),
  }
}

export async function runEvalSuite(scenarios: EvalScenario[]): Promise<EvalReport> {
  const ids = new Set<string>()
  for (const scenario of scenarios) {
    if (ids.has(scenario.id)) throw new Error(`Duplicate eval scenario id: ${scenario.id}`)
    ids.add(scenario.id)
  }
  const results: EvalScenarioResult[] = []
  // Sequential on purpose: scenarios share the stubbed provider endpoint.
  for (const scenario of scenarios) results.push(await runEvalScenario(scenario))
  const byCategory: EvalReport['byCategory'] = {}
  for (const result of results) {
    const entry = byCategory[result.category] ?? { total: 0, passed: 0 }
    entry.total += 1
    if (result.passed) entry.passed += 1
    byCategory[result.category] = entry
  }
  const passed = results.filter(result => result.passed).length
  return {
    total: results.length,
    passed,
    failed: results.length - passed,
    passRate: results.length === 0 ? 0 : passed / results.length,
    byCategory,
    results,
    failures: results.filter(result => !result.passed),
  }
}

/** Plain-text summary for logs and failure messages, including each failed check. */
export function formatEvalReport(report: EvalReport): string {
  const lines = [`Agent evals: ${report.passed}/${report.total} passed (${(report.passRate * 100).toFixed(1)}%)`]
  for (const [category, entry] of Object.entries(report.byCategory)) lines.push(`  ${category}: ${entry.passed}/${entry.total}`)
  for (const failure of report.failures) {
    lines.push(`FAILED ${failure.id} [${failure.category}] -> ${failure.transcript?.outcome ?? ''}`)
    for (const check of failure.checks.filter(item => !item.pass)) lines.push(`    - ${check.name}${check.detail ? `: ${check.detail}` : ''}`)
  }
  return lines.join('\n')
}
