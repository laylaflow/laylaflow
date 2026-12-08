/** Plain-language view of an agent run's decision trail. Pure, so it can be unit tested. Never trusts the stored shape. */

export interface TraceView {
  stop: { label: string; ok: boolean }
  flags: string[]
  steps: Array<{ key: string; text: string; problem: boolean }>
  dropped: number
}

const STOP: Record<string, { label: string; ok: boolean }> = {
  answered: { label: 'Finished with an answer', ok: true },
  max_iterations: { label: 'Stopped: reached the iteration limit', ok: false },
  tool_limit: { label: 'Stopped: reached the tool-call limit', ok: false },
  token_budget: { label: 'Stopped: reached the token budget for this run', ok: false },
  deadline: { label: 'Stopped: ran out of time', ok: false },
  cancelled: { label: 'Stopped: cancelled', ok: false },
  budget_refused: { label: 'Not run: the daily AI budget was reached', ok: false },
  policy_refused: { label: 'Stopped: your organization\'s model policy no longer allows this model', ok: false },
  interrupted: { label: 'Stopped: the process running it ended before it finished', ok: false },
  error: { label: 'Stopped: an error occurred', ok: false },
}
const FLAGS: Record<string, string> = {
  usage_not_reported: 'The provider did not report usage, so token counts are estimates',
  tool_error: 'At least one tool call failed',
  unknown_tool: 'The model asked for a tool that does not exist',
  truncated_result: 'A tool result was cut off for being too large',
  fallback_model_used: 'A fallback model served this run',
  answered_after_tool_error: 'The answer came after a failed tool call, so check it',
  no_answer: 'The run did not produce an answer',
  steps_lost: 'What it did before it stopped was not recorded',
}
const OUTCOME: Record<string, { text: string; problem: boolean }> = {
  ok: { text: 'worked', problem: false },
  error: { text: 'failed', problem: true },
  unknown_tool: { text: 'no such tool', problem: true },
  invalid_arguments: { text: 'arguments were not valid', problem: true },
}
const num = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.trunc(value) : null)
// Names come from the database but originate from a model: show only plain identifiers.
const plain = (value: unknown, max = 64) => (typeof value === 'string' && /^[\w.:()\- ]{1,64}$/.test(value) ? value.slice(0, max) : '(hidden)')

export function describeTrace(trace: unknown): TraceView | null {
  if (!trace || typeof trace !== 'object' || Array.isArray(trace)) return null
  const t = trace as Record<string, unknown>
  if (t.version !== 1 || !Array.isArray(t.steps) || typeof t.stopReason !== 'string') return null
  const steps = t.steps.slice(0, 40).flatMap((raw, index) => {
    if (!raw || typeof raw !== 'object') return []
    const s = raw as Record<string, unknown>
    const key = `${index}`
    if (s.kind === 'answer') {
      const chars = num(s.answerChars)
      return [{ key, text: chars === null ? 'Wrote the answer' : `Wrote the answer (${chars.toLocaleString()} characters)`, problem: false }]
    }
    const outcome = OUTCOME[String(s.outcome)] ?? { text: 'outcome unknown', problem: true }
    const keys = Array.isArray(s.argKeys) ? s.argKeys.slice(0, 12).map(item => plain(item, 40)) : []
    const size = num(s.resultChars)
    const parts = [`Called ${plain(s.tool)}`, keys.length ? `with ${keys.join(', ')}` : 'with no arguments', outcome.text]
    if (size !== null) parts.push(`${size.toLocaleString()} characters back${s.truncated === true ? ' (cut off)' : ''}`)
    return [{ key, text: parts.join(' · '), problem: outcome.problem }]
  })
  const flags = Array.isArray(t.uncertainty) ? t.uncertainty.flatMap(item => (typeof item === 'string' && FLAGS[item] ? [FLAGS[item]] : [])) : []
  return { stop: STOP[t.stopReason] ?? { label: 'Ended', ok: false }, flags, steps, dropped: num(t.droppedSteps) ?? 0 }
}
