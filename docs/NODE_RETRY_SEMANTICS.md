# Node retry semantics (`src/services/safe-node-retry.ts`)

- Only steps that are safe to repeat are retried (`safeToRetry`). The helper never infers safety from an error: a write whose outcome is unknown (timeout after the request was sent, connection reset mid-write) is not retried; it surfaces as the step's error.
- Retries are bounded by count (default ceiling 3, up to 5 with an explicit per-node policy) **and by time**: the waits plus the attempts may not exceed `DEFAULT_MAX_RETRY_ELAPSED_MS` (2 minutes) unless a caller passes `maxElapsedMs`. When the next wait would pass the budget the last real error is returned immediately with `retryStoppedReason: 'elapsed_budget'`, instead of parking a worker. (Before, a provider `Retry-After` of up to 10 minutes was slept through on each retry.)
- Own backoff doubles from the base up to the cap and is **jittered** to 50–100 % of the computed wait, so many steps failing together do not retry in lockstep. A provider `Retry-After` is never shortened; it is lengthened by up to 25 % for the same reason.
- An aborted run stops waiting at once and returns `EXECUTION_ABORTED`.
- Verified by `418-retry-jitter-and-budget.test.ts` and `375-node-retry-policy.test.ts` (injected random source and clock; no real sleeping).
