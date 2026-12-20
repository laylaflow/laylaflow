import { classifyNodeErrorRetry } from './node-retry-policy'

/**
 * Automatic retry for agent READ tools only.
 *
 * A read never changes provider state, so repeating one cannot repeat a side
 * effect. Transient failures ('rejected' and 'ambiguous' in node-retry-policy)
 * are retried a bounded number of times with backoff. Definitive verdicts
 * ('permanent', including PROVIDER_OUTCOME_UNKNOWN) are returned at once.
 * Writes never go through this helper. They are proposals, and the ledger and
 * reconciliation rules govern them.
 */
export const AGENT_READ_MAX_ATTEMPTS = 3
export const AGENT_READ_BACKOFF_MS: readonly number[] = [250, 1000]

export interface AgentReadOutcome {
  error?: string
  code?: string
  retryable?: boolean
}

export interface AgentReadRetryOptions {
  signal?: AbortSignal
  sleep?: (ms: number) => Promise<void>
}

const defaultSleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

export async function runAgentReadWithRetry<T extends AgentReadOutcome>(
  attempt: () => Promise<T>,
  options: AgentReadRetryOptions = {},
): Promise<{ result: T; attempts: number }> {
  const sleep = options.sleep ?? defaultSleep
  for (let attemptNo = 1; ; attemptNo++) {
    const result = await attempt()
    if (!result.error) return { result, attempts: attemptNo }
    if (attemptNo >= AGENT_READ_MAX_ATTEMPTS) return { result, attempts: attemptNo }
    if (options.signal?.aborted) return { result, attempts: attemptNo }
    if (classifyNodeErrorRetry({ code: result.code, retryable: result.retryable }) === 'permanent') {
      return { result, attempts: attemptNo }
    }
    const delay = AGENT_READ_BACKOFF_MS[attemptNo - 1] ?? AGENT_READ_BACKOFF_MS[AGENT_READ_BACKOFF_MS.length - 1]
    await sleep(delay)
  }
}
