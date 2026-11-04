# FlowPilot AI v31 — lease-first validation for corrupt execution snapshots

## Scope

This remediation remains focused on the core automation runtime. It fixes a worker recovery defect discovered while reviewing the v30 execution lifecycle. It does not represent the complete CI pipeline as passing and does not claim release certification.

## Defect found and fixed

`src/services/execution-worker.ts` previously parsed and validated `executions.workflow_definition` before claiming the execution lease. On invalid/missing stored snapshots, the worker called `markExecutionFailed` without a worker ID. That helper intentionally only updates `pending` records before a claim. Consequently, a stale `running` execution with a corrupt/missing snapshot could be repeatedly rediscovered but never transitioned to a terminal state.

The worker now claims the execution and runs atomic stale-state reconciliation before validating the persisted workflow snapshot. This preserves the safety ordering:

1. Validate the queued job's execution/workflow/project scope.
2. Claim the durable execution lease.
3. Reconcile crash state; an in-flight node still produces an explicit ambiguous failure and is never automatically replayed.
4. Validate the persisted workflow snapshot and DAG under the claimed lease.
5. If the snapshot is invalid, fail only if the current worker still owns the lease.

`markExecutionFailed` now clears `worker_lease_id` and `worker_heartbeat_at` in the same guarded update that persists failure. For a running execution, the update still requires both `status='running'` and the exact worker lease ID, so an old worker cannot fail a replacement worker's execution. For pre-claim pending failures, the update remains limited to `status='pending'`.

## Regression protection added

- Added a contract test to `src/__tests__/47-stale-execution-recovery.test.ts` asserting claim → reconciliation → snapshot validation order and lease-clearing failure behavior.
- Added production-verifier invariants to `scripts/verify-production.mjs` for the ordering and guarded failure cleanup.

The Bun contract test itself has not been executed in this environment because Bun is unavailable. The production verifier's static ordering/cleanup assertions were executed successfully.

## Checks executed

- `node scripts/verify-production.mjs` — passed.
- `node scripts/generate-openapi.mjs --check` — passed; 65 paths and 93 operations.
- `node scripts/test-safe-node-retry.cjs` — passed, 4 runtime scenarios.
- `node scripts/test-ai-pricing.cjs` — passed, 25/25.
- `node scripts/test-ai-invoice-csv.cjs` — passed.
- `node scripts/test-ai-money.cjs` — passed, 13 assertions.
- `node scripts/test-ai-request-body.cjs` — passed, 4 cases.
- TypeScript/TSX transpilation scan — 266 files, zero syntax errors.

## Still blocked / not claimed

The full Bun suite, ESLint, semantic project typecheck, Next.js production build, and PostgreSQL integration tests (including crash recovery and concurrent leases) remain unverified here because the required runtime/dependencies are unavailable. A static check is not a substitute for the requested disposable-PostgreSQL CI run. The v31 archive is not release-certified.

## Database safety

No live Supabase connection was made and no migration was applied. This fix changes application worker logic and tests/verifier only; no new database migration is required.
