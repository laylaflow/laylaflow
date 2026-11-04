# FlowPilot AI remediation report — v35

## Fixed: in-memory queue fallback did not honor job-ID idempotency

The in-memory queue manager accepted every `enqueue()` call, even when the same `jobId` already existed. This differed from the Redis/BullMQ implementation and meant duplicate queue publication could insert multiple entries for one durable execution in development, tests, or environments using the memory fallback. Recovery and duplicate trigger paths could therefore behave differently depending on queue backend.

The in-memory `enqueue()` now returns the existing job ID when that ID is already registered, matching the deduplication contract expected from BullMQ. Explicit recovery/republication continues through `requeue()`, which is the intended path to reset completed/failed jobs for durable recovery. Added `src/__tests__/52-memory-queue-idempotency.test.ts` and a production static-verifier invariant.

## Verification status

This is a backend parity fix; the contract test is authored but Bun execution remains unverified in the current environment. Run the complete test suite, semantic TypeScript check, lint, production build, and PostgreSQL/concurrency tests before claiming production readiness.
