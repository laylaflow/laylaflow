# LaylaFlow AI remediation report — v34

## Fixed: transient queue outages incorrectly failed already-persisted executions

`startExecution()` durably inserted an execution before queue publication, but for non-scheduled executions a queue publish error then marked the row failed and threw. This created contradictory semantics: the durable trigger had been accepted by the database, but callers saw failure and could retry, creating a second execution. It also defeated the pending-execution recovery scan because the row was no longer pending.

Now every execution that has been durably inserted remains pending if queue publication fails. `startExecution()` logs the condition and returns the existing execution ID; the worker's bounded pending-execution recovery scan can republish that exact ID. This applies to webhook, manual, API, replay, and other trigger paths, not only scheduled occurrences. It prevents queue infrastructure outages from masquerading as execution failures and avoids encouraging duplicate trigger retries.

Added `src/__tests__/51-durable-enqueue-failure.test.ts` and production verifier invariants.

## Verification status

Static production invariants, OpenAPI check, available standalone runtime checks, TypeScript syntax scan, and archive integrity are run for the v34 package. Bun test execution, semantic TypeScript, lint, Next.js production build, and PostgreSQL integration/concurrency tests remain unverified until executed in the full project environment. This is not a production-readiness certification.
