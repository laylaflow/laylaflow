/**
 * "On error: continue" for a step. A failed step is turned into a normal
 * output carrying the error, so later steps and conditions can react to it
 * ({{ $["step"].failed }}, {{ $["step"].error.message }}) instead of the whole
 * run stopping. Cancellation and unknown-outcome failures never continue,
 * because those must stay visible for review.
 */
export type StepOnError = 'stop' | 'continue'

const NEVER_CONTINUE_CODES = new Set([
  'EXECUTION_OUTCOME_UNKNOWN',
  'PROVIDER_OUTCOME_UNKNOWN',
  'WORKER_CRASH_DURING_NODE',
  'EXECUTION_ABORTED',
  'EXECUTION_CANCELLED',
])

export function readStepOnError(data: Record<string, unknown> | undefined): StepOnError {
  return data?.onError === 'continue' ? 'continue' : 'stop'
}

export function canContinueAfterError(
  nodeType: string,
  data: Record<string, unknown> | undefined,
  error: { code?: string } | undefined,
): boolean {
  if (!error) return false
  if (readStepOnError(data) !== 'continue') return false
  if (nodeType.endsWith('_trigger') || nodeType === 'trigger') return false
  return !NEVER_CONTINUE_CODES.has(String(error.code || ''))
}

export function failedStepOutput(error: { message: string; code?: string }, original: Record<string, unknown>): Record<string, unknown> {
  return {
    ...original,
    failed: true,
    error: { message: error.message, code: error.code || 'NODE_EXECUTION_FAILED' },
  }
}
