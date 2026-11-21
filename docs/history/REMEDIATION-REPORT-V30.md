# LaylaFlow AI v30 — automation runtime recovery hardening

## Scope

This release stays focused on the automation engine: stale worker leases, workflow crash recovery, durable node checkpoints, and avoiding duplicate provider side effects. It does not add business-page/dashboard scope.

## Defect fixed

Migration `0046_atomic_stale_execution_reconciliation.sql` previously marked an execution failed when a worker crashed during a potentially side-effecting node, but retained the new recovery worker's lease ID and heartbeat. The worker returns immediately on `ambiguous_failed`, before its normal `finally` cleanup runs. That left terminal failed executions with stale lease metadata.

The reconciliation transaction now clears `worker_lease_id` and `worker_heartbeat_at` while it records the failed execution and ambiguous node outcome.

## More realistic database regression coverage

`supabase/tests/0046_stale_execution_recovery.sql` now models the actual sequence:

1. Seed a running execution with an expired heartbeat and a prior worker lease.
2. Claim it with a different recovery worker using `claim_execution`.
3. Assert the new lease owner was persisted.
4. Reconcile the execution with the new lease.
5. For an execution with no in-flight node, assert the prior successful condition checkpoint and context survive.
6. For an execution with a running email/provider node, assert both the node and execution become failed with an explicit unknown provider outcome.
7. Assert the old worker and an unrelated worker are rejected after lease transfer.
8. Assert the terminal ambiguous execution has no remaining lease ID or heartbeat.

The Bun contract test and `scripts/verify-production.mjs` now check for lease cleanup and the new reclaim lifecycle. CI's database job name explicitly describes the invoice, stale-recovery, and concurrent-lease SQL tests.

## Checks run and passed

- `node scripts/verify-production.mjs` — passed.
- `node scripts/generate-openapi.mjs --check` — passed; 65 paths, 93 operations.
- `node scripts/test-safe-node-retry.cjs` — 4 runtime scenarios passed.
- `node scripts/test-ai-pricing.cjs` — 25/25 passed.
- `node scripts/test-ai-invoice-csv.cjs` — passed.
- `node scripts/test-ai-money.cjs` — 13 assertions passed.
- `node scripts/test-ai-request-body.cjs` — 4 cases passed.
- CI YAML and Supabase TOML parsing — passed.
- Concurrent lease shell script syntax — passed.
- TypeScript/TSX transpilation scan — 262 files, zero syntax diagnostics.

## Release gates still blocked in this environment

I attempted dependency installation, but `npm install --ignore-scripts --no-audit --no-fund --package-lock=false` timed out. A real `tsc --noEmit --pretty false` attempt fails because dependencies/type declarations are unavailable (including `next`, `bun:test`, Node types, and other modules). Bun, ESLint, Next.js, `psql`, Supabase CLI, and Docker are not installed here.

As a result, the full Bun suite, ESLint, Next.js production build, and PostgreSQL migration/concurrency tests have **not** been executed. The database tests are wired into disposable local Supabase CI, but their success must be observed in a real run. This archive is not release-certified.

## Database safety

No live Supabase connection was made. No migration was applied to a live database. Migration `0046` remains a local source change until it is applied and tested in a disposable database.
