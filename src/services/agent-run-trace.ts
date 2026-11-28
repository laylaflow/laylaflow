import type { RouteAttempt } from './ai-routing'

/**
 * A bounded, secret-free decision trail for one agent run.
 *
 * It is built only from facts the server observed, never from model text or
 * tool payloads: which tool the model chose, the NAMES of the arguments it
 * passed (never their values), whether the call worked, how big the result was
 * and whether it was cut off, how the run ended, and a fixed vocabulary of
 * uncertainty signals. The model's own reasoning, the prompt, arguments and
 * results are deliberately not recorded, because any of them can hold secrets
 * or personal data and none can be trusted as an account of why something happened.
 */

export type TraceOutcome = 'ok' | 'error' | 'unknown_tool' | 'invalid_arguments'
export type TraceStopReason = 'answered' | 'max_iterations' | 'tool_limit' | 'token_budget' | 'deadline' | 'cancelled' | 'budget_refused' | 'policy_refused' | 'interrupted' | 'error'
export type TraceUncertainty = 'usage_not_reported' | 'tool_error' | 'unknown_tool' | 'truncated_result' | 'fallback_model_used' | 'answered_after_tool_error' | 'no_answer' | 'steps_lost' | 'provider_outcome_unknown'

export interface TraceStep {
  step: number
  kind: 'tool' | 'answer'
  tool?: string
  argKeys?: string[]
  outcome?: TraceOutcome
  resultChars?: number
  truncated?: boolean
  /** Length only: the model's accompanying text is never stored. */
  reasoningChars?: number
  answerChars?: number
}

export interface AgentRunTrace {
  version: 1
  steps: TraceStep[]
  droppedSteps: number
  stopReason: TraceStopReason
  uncertainty: TraceUncertainty[]
}

/** What the loop reports after each step. Carries no values, only shapes. */
export interface LoopStepEvent {
  kind: 'tool' | 'answer'
  tool?: string
  argKeys?: string[]
  outcome?: TraceOutcome
  resultChars?: number
  truncated?: boolean
  reasoningChars?: number
  answerChars?: number
}

export const TRACE_MAX_STEPS = 40
const MAX_ARG_KEYS = 12
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/
const SAFE_KEY = /^[A-Za-z_][A-Za-z0-9_.-]{0,39}$/

const count = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.min(10_000_000, Math.trunc(value))) : undefined)

/** Argument names the model chose are untrusted text: keep only short identifier-shaped ones. */
export function safeArgKeys(keys: unknown): string[] {
  if (!Array.isArray(keys)) return []
  const out: string[] = []
  for (const key of keys) {
    if (typeof key !== 'string') continue
    const clean = SAFE_KEY.test(key) ? key : '(other)'
    if (!out.includes(clean)) out.push(clean)
    if (out.length >= MAX_ARG_KEYS) break
  }
  return out
}

export function createTraceRecorder() {
  const steps: TraceStep[] = []
  let dropped = 0
  let sawToolError = false
  let sawUnknownTool = false
  let sawTruncation = false
  let answered = false
  return {
    onStep(event: LoopStepEvent) {
      if (event.kind === 'tool') {
        if (event.outcome === 'unknown_tool') sawUnknownTool = true
        else if (event.outcome && event.outcome !== 'ok') sawToolError = true
        if (event.truncated) sawTruncation = true
      } else answered = true
      if (steps.length >= TRACE_MAX_STEPS) { dropped += 1; return }
      const step: TraceStep = { step: steps.length + 1, kind: event.kind === 'answer' ? 'answer' : 'tool' }
      if (event.kind === 'tool') {
        // An unknown tool name is model text: it is stored only when it looks like a plain identifier.
        step.tool = typeof event.tool === 'string' && SAFE_NAME.test(event.tool) ? event.tool : '(invalid name)'
        step.argKeys = safeArgKeys(event.argKeys)
        step.outcome = event.outcome ?? 'ok'
        const chars = count(event.resultChars)
        if (chars !== undefined) step.resultChars = chars
        if (event.truncated) step.truncated = true
      } else {
        const chars = count(event.answerChars)
        if (chars !== undefined) step.answerChars = chars
      }
      const reasoning = count(event.reasoningChars)
      if (reasoning !== undefined && reasoning > 0) step.reasoningChars = reasoning
      steps.push(step)
    },
    build(params: { stopReason: TraceStopReason; usageReported?: boolean; attempts?: RouteAttempt[] }): AgentRunTrace {
      const uncertainty: TraceUncertainty[] = []
      if (params.usageReported === false) uncertainty.push('usage_not_reported')
      if (sawToolError) uncertainty.push('tool_error')
      if (sawUnknownTool) uncertainty.push('unknown_tool')
      if (sawTruncation) uncertainty.push('truncated_result')
      if (params.attempts && params.attempts.some(attempt => attempt.role === 'fallback' && attempt.outcome === 'succeeded')) uncertainty.push('fallback_model_used')
      if (params.attempts && params.attempts.some(attempt => attempt.code === 'PROVIDER_OUTCOME_UNKNOWN')) uncertainty.push('provider_outcome_unknown')
      if (params.stopReason === 'answered' && (sawToolError || sawUnknownTool)) uncertainty.push('answered_after_tool_error')
      if (params.stopReason !== 'answered' || !answered) uncertainty.push('no_answer')
      return { version: 1, steps: steps.slice(), droppedSteps: dropped, stopReason: params.stopReason, uncertainty: [...new Set(uncertainty)] }
    },
  }
}

/** Map how a run ended to the fixed stop vocabulary. Never echoes an error message. */
export function stopReasonFor(error: unknown, budgetRefused = false): TraceStopReason {
  if (budgetRefused) return 'budget_refused'
  const code = error && typeof error === 'object' ? (error as { code?: unknown }).code : undefined
  const message = error instanceof Error ? error.message : ''
  if (error instanceof Error && error.name === 'AiModelPolicyRefusedError') return 'policy_refused'
  if (code === 'RUN_INTERRUPTED') return 'interrupted'
  if (code === 'AGENT_MAX_ITERATIONS') return 'max_iterations'
  if (code === 'AGENT_CANCELLED') return 'cancelled'
  if (code === 'AGENT_DEADLINE') return 'deadline'
  if (code === 'AGENT_TOKEN_BUDGET') return 'token_budget'
  if (message.includes('maximum tool-call limit')) return 'tool_limit'
  return 'error'
}
