/**
 * "On error: continue" for a step. A failed step is turned into a normal
 * output carrying the error, so later steps and conditions can react to it
 * ({{ $["step"].failed }}, {{ $["step"].error.message }}) instead of the whole
 * run stopping. Cancellation and unknown-outcome failures never continue,
 * because those must stay visible for review.
 */
/** `default`: carry on and hand later steps a fallback value (merged with the failure details). */
export type StepOnError = 'stop' | 'continue' | 'default'

const NEVER_CONTINUE_CODES = new Set([
  'EXECUTION_OUTCOME_UNKNOWN',
  'PROVIDER_OUTCOME_UNKNOWN',
  // The write guard refuses a write whose earlier attempt may already have reached the provider.
  'EXTERNAL_WRITE_OUTCOME_UNKNOWN',
  'WORKER_CRASH_DURING_NODE',
  'EXECUTION_ABORTED',
  'EXECUTION_CANCELLED',
])

export function readStepOnError(data: Record<string, unknown> | undefined): StepOnError {
  return data?.onError === 'continue' ? 'continue' : data?.onError === 'default' ? 'default' : 'stop'
}

/** The fallback fields for "continue with a default value". Accepts an object or JSON text; anything else is none. */
export function readStepFallback(data: Record<string, unknown> | undefined): Record<string, unknown> {
  if (readStepOnError(data) !== 'default') return {}
  let value: unknown = data?.onErrorDefault
  if (typeof value === 'string') { try { value = JSON.parse(value) } catch { return {} } }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const { failed: _failed, error: _error, ...rest } = value as Record<string, unknown>
  return rest
}

export function canContinueAfterError(
  nodeType: string,
  data: Record<string, unknown> | undefined,
  error: { code?: string } | undefined,
): boolean {
  if (!error) return false
  if (readStepOnError(data) === 'stop') return false
  if (nodeType.endsWith('_trigger') || nodeType === 'trigger') return false
  return !NEVER_CONTINUE_CODES.has(String(error.code || ''))
}

export function failedStepOutput(error: { message: string; code?: string }, original: Record<string, unknown>, fallback: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    ...original,
    ...fallback,
    failed: true,
    error: { message: error.message, code: error.code || 'NODE_EXECUTION_FAILED' },
  }
}
