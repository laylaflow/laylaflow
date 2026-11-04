# Remediation Report v37 — API trigger request idempotency

## Defect
The authenticated manual workflow execution endpoint did not consume an `Idempotency-Key`. Client retries after a lost HTTP response could create multiple durable executions for the same logical request. The existing webhook delivery ledger did not cover this API path.

## Implementation
- Added optional `triggerIdempotencyKey` support to `startExecution()`.
- Bound each key to a SHA-256 digest of the workflow, project, trigger type, sanitized trigger payload, and workflow version.
- Added a preflight lookup for fast repeat handling and a database unique index to close concurrent-request races.
- On a unique-key race, resolves the winning execution and compares request digests. Same request returns the existing execution ID; different payload reuse throws `IdempotencyConflictError`.
- Manual execute route accepts and validates `Idempotency-Key`, and returns HTTP 409 when the same key is reused with different request content.
- Added migration `0047_trigger_request_idempotency.sql` and contract tests for repeated requests, conflicting key reuse, and no-key independent executions.
- Added static verifier assertions.

## Verification
Production verifier, OpenAPI check, and existing standalone runtime checks passed after the implementation. Bun is unavailable and `node_modules` is absent, so the new Bun contract tests, full semantic typecheck, ESLint, production build, and PostgreSQL migration/concurrency tests remain unverified. The migration has not been applied to a live Supabase project.

## Semantics and limitations
- Idempotency is opt-in for this API route: callers must send a stable key to make retries converge.
- Keys are scoped per workflow, and bound to request content to avoid silently returning a prior execution for a different payload.
- Webhook providers continue to use the separate delivery reservation flow.
- This change does not claim exactly-once external side effects; those remain at-most-once automatically on ambiguous in-flight action recovery, with explicit review required before retry.
