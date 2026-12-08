/**
 * Loop guard for the agent tool loop.
 *
 * A model that is stuck keeps asking for the same tool with the same
 * arguments (or alternates between a few calls, which repeats each of them)
 * until the run hits its tool-call cap, spending tokens and provider calls on answers it already has. This
 * guard is a small pure state machine the orchestrator consults before it
 * executes each tool call:
 *
 * - `ok`    run the tool normally (the first two identical calls are always
 *           allowed, because a retry after a transient error is legitimate);
 * - `warn`  the same call has now been made at least WARN_AT times: do NOT
 *           execute it, tell
 *           the model the earlier results already answer it and it should
 *           use them or give its final answer;
 * - `stop`  the model ignored the warning and kept repeating (STOP_AT
 *           identical calls): end the run with a clear error instead of
 *           spending the rest of the budget.
 *
 * Signatures use the tool name plus a canonical (key-sorted) form of the
 * arguments, so `{a:1,b:2}` and `{b:2,a:1}` are the same call.
 */

export const LOOP_WARN_AT = 3
export const LOOP_STOP_AT = 5
export const AGENT_LOOP_DETECTED_ERROR = 'AGENT_LOOP_DETECTED'

export type LoopVerdict = 'ok' | 'warn' | 'stop'

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize)
  if (value && typeof value === 'object') {
    const source = value as Record<string, unknown>
    const out: Record<string, unknown> = {}
    for (const key of Object.keys(source).sort()) out[key] = canonicalize(source[key])
    return out
  }
  return value
}

/** Stable identity of a tool call: name plus key-sorted arguments. Unparseable arguments use the raw text. */
export function toolCallSignature(toolName: string, rawArguments: string): string {
  let normalized = rawArguments
  try {
    normalized = JSON.stringify(canonicalize(JSON.parse(rawArguments)))
  } catch {
    // Keep the raw text: an invalid-arguments call repeated verbatim is still a repeat.
  }
  return `${toolName}\u0000${normalized}`
}

export interface AgentLoopGuard {
  /** Record the next tool call of the run and get the verdict for it. */
  record(toolName: string, rawArguments: string): LoopVerdict
  /** How many times this exact call has been recorded so far. */
  count(toolName: string, rawArguments: string): number
}

export function createAgentLoopGuard(): AgentLoopGuard {
  const counts = new Map<string, number>()
  return {
    record(toolName, rawArguments) {
      const signature = toolCallSignature(toolName, rawArguments)
      const seen = (counts.get(signature) ?? 0) + 1
      counts.set(signature, seen)
      if (seen >= LOOP_STOP_AT) return 'stop'
      if (seen >= LOOP_WARN_AT) return 'warn'
      return 'ok'
    },
    count(toolName, rawArguments) {
      return counts.get(toolCallSignature(toolName, rawArguments)) ?? 0
    },
  }
}

/** The observation the model receives instead of a result when a call is refused as a repeat. */
export function loopWarningObservation(toolName: string): string {
  return `Error: You already called '${toolName}' with these same arguments, or are alternating between the same calls, and the earlier results have not changed. Do not repeat it. Use the results you already have to answer, or call a different tool with different arguments.`
}
