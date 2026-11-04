# Remediation Report v39 — fenced skip checkpoints and stable HTTP action keys

## Defects addressed

1. The DAG scheduler marked a node skipped in in-memory state before checking whether its durable `node_executions` insert succeeded. A transient insert failure could therefore leave a missing checkpoint while downstream resolution continued.
2. The skip-checkpoint insert was not atomic with worker-lease validation. A worker could lose its lease after a local check and still insert a stale skipped checkpoint.
3. Generic HTTP write idempotency keys were derived from the node-execution row ID. That ID is newly generated on each node start, so re-entering the same logical node in the same execution could generate a different provider key.

## Implementation

- Added `checkpoint_node_skipped(...)`, which locks the execution row, verifies `status = running` and the exact current lease, then inserts the skipped checkpoint transactionally. Execute is revoked from `PUBLIC`, `anon`, and `authenticated` and granted only to `service_role`.
- The engine uses the RPC whenever a worker lease exists, throws on a false result or database error, and only marks the node complete after durable checkpoint persistence. The lease-free in-process/test path also checks insert errors.
- Generic HTTP `POST`, `PUT`, and `PATCH` requests now derive the idempotency key from a versioned namespace plus durable execution ID, workflow node ID, and HTTP method, rather than the ephemeral node-execution row ID. This key is stable for re-entry of the same node in the same execution. Provider support for `Idempotency-Key` is still required for remote deduplication; arbitrary providers may ignore it.
- Added `src/__tests__/55-checkpoint-and-action-identity.test.ts`, `supabase/tests/0048_fenced_skipped_node_checkpoints.sql`, and production-verifier invariants.

## Verification performed

- `node scripts/verify-production.mjs`: passed, including new v39 invariants.
- `node scripts/generate-openapi.mjs --check`: passed (65 paths / 93 operations).
- Existing standalone safe-retry, AI pricing/cache, invoice CSV, exact-money, and bounded-request-body runtime checks passed.
- TypeScript/TSX parser scan: 269 files, zero parse errors.
- Archive integrity checked after packaging.

## Not yet verified

The Bun test suite, semantic TypeScript typecheck, ESLint, Next.js production build, and PostgreSQL integration tests were not run in this environment because Bun, project dependencies, and PostgreSQL/Docker tooling are unavailable. In particular, the new SQL regression test must be executed against disposable PostgreSQL in CI. No live Supabase database was connected to and no migration was applied to a live database.
