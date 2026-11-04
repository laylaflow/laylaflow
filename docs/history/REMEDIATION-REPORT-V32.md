# FlowPilot AI v32 — preserve due schedule occurrences on transient failure

## Scope

This pass continues the automation-runtime audit and fixes a scheduler correctness defect. It includes the v31 lease-first workflow-snapshot validation fix and the v32 scheduler retry fix. It does not claim full CI or release certification.

## Defect found and fixed

In `src/services/execution-worker.ts`, the scheduler's generic error handler previously computed the next cron occurrence, advanced `next_run_at`, and cleared the schedule claim after any error while processing a due occurrence. A transient database failure before a durable execution was inserted could therefore consume the occurrence without creating an execution. The occurrence was silently lost even though the scheduler had not successfully persisted/enqueued it.

The catch path now preserves `next_run_at`, `schedule_claimed_for`, `schedule_claimed_at`, and `schedule_claim_token`. `claim_due_schedules` already reclaims an abandoned claim after five minutes, so the same occurrence is retried with bounded delay. `scheduleRunKey` continues to provide idempotency if the original attempt did persist an execution before the error became visible. The intentionally skipped inactive/invalid workflow branch still advances to the next occurrence; this change affects the generic error path only.

Added `src/__tests__/49-schedule-retry-contract.test.ts` and production-verifier assertions to protect against advancing/clearing a due occurrence in the generic catch path.

## v31 fix included

The worker now claims the execution and reconciles stale crash state before validating the persisted workflow snapshot. This prevents a corrupt/missing snapshot on a stale running execution from remaining stuck forever because pre-claim failure handling only allowed pending records to be failed. Failure updates clear the lease and heartbeat atomically while requiring the current worker lease for running records.

## Checks executed

- `node scripts/verify-production.mjs` — passed, including the new scheduler and lease-validation invariants.
- `node scripts/generate-openapi.mjs --check` — passed; 65 paths and 93 operations.
- `node scripts/test-safe-node-retry.cjs` — passed, 4 runtime scenarios.
- `node scripts/test-ai-pricing.cjs` — passed, 25/25.
- `node scripts/test-ai-invoice-csv.cjs` — passed.
- `node scripts/test-ai-money.cjs` — passed, 13 assertions.
- `node scripts/test-ai-request-body.cjs` — passed, 4 cases.
- TypeScript/TSX transpilation scan — 267 files, zero syntax errors.
- ZIP integrity — passed.

## Still blocked / not claimed

The Bun suite (including new contract tests), ESLint, full semantic project typecheck, Next.js production build, and PostgreSQL integration tests (crash recovery, invoice reconciliation, concurrent leases) have not been executed in this environment because required runtime/dependencies are unavailable. The complete CI pipeline still needs a successful run on a dependency-complete runner with disposable PostgreSQL/Supabase. This archive is not release-certified.

## Database safety

No live Supabase connection was made and no migration was applied. These fixes are application worker logic, tests, and verification only.
