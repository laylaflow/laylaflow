# Remediation Report v38 — prevent unsafe full-workflow retries

## Defect
The retry endpoint created a new execution from the beginning of a failed workflow. If earlier nodes had completed external actions (for example, sending a message or making a write request), retrying the entire workflow could repeat those actions. A node interrupted during a provider call could also have an unknown outcome.

## Implementation
- Retry endpoint now reads the prior run's persisted node execution records before creating a new run.
- It blocks retries with HTTP 409 when a completed node may have performed a side effect, or when a failed/interrupted node records `EXECUTION_OUTCOME_UNKNOWN`, `WORKER_CRASH_DURING_NODE`, or `outcome: unknown`.
- Completed known-pure control/transform nodes are allowed. Completed HTTP requests are allowed only for GET/HEAD/OPTIONS.
- Response code `RETRY_MAY_DUPLICATE_SIDE_EFFECT` explains why provider reconciliation is needed first.
- Added production-verifier invariants.

## Important limitation
This is a safety gate, not checkpoint-aware resume. It deliberately blocks some retries that might be safe, because the current retry API restarts from the beginning and cannot reliably prove side-effect idempotency for arbitrary providers. The end-to-end product fix is a durable resume/retry flow that continues from persisted checkpoints while preserving action idempotency; until that exists, failing closed is safer than duplicating external effects.

## Verification
Production verifier, OpenAPI check, standalone runtime checks, and TypeScript/TSX syntax scan are the available checks. Bun tests, full semantic typecheck, lint, production build, and PostgreSQL migration/concurrency tests remain unverified because dependencies and database tooling are unavailable here. No live migration was applied.
