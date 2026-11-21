# LaylaFlow AI remediation report — v33

## Fixed: webhook execution could start before its idempotency reservation was finalized

The webhook handler previously called `startExecution()` with its default background behavior. That persisted the execution and immediately published it to the worker queue, before `attach_webhook_delivery` and `finish_webhook_delivery` completed. A fast worker could begin workflow side effects while the delivery was still not durably marked queued. If attachment/finalization then failed, this could leave an execution that had already started while the delivery key was released or remained in a recoverable intermediate state.

The handler now persists webhook executions with `background: false`, attaches and finalizes the idempotency reservation, and only then publishes the queue job. If queue publication fails, it does not incorrectly mark the execution failed: the durable pending-execution recovery scan republishes it after its bounded recovery delay. The same ordering applies to webhooks without a sender idempotency key, while deduplication remains dependent on a stable key supplied by the sender/provider.

Added `src/__tests__/50-webhook-publication-order.test.ts` and production-verifier invariants for this ordering.

## Verification status

This change has not been called production-ready. Bun contract tests, semantic TypeScript, lint, full Next.js build, PostgreSQL migration/integration tests, and concurrent delivery tests still require execution in the project environment. In particular, the new ordering test is authored but could not be run in this environment if Bun/dependencies remain unavailable.
