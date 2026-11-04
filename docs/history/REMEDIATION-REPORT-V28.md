# FlowPilot AI v28 — core execution recovery hardening

## Scope

This pass focuses on the AI automation runtime lifecycle, not business-page/dashboard work. It fixes stale-running execution recovery and closes a worker-lease race at the node-start boundary.

## Defects addressed

### 1. Running executions could be stranded after queue job termination

The worker previously recovered durable `pending` executions, but did not independently scan `running` executions whose worker heartbeat had gone stale. If the original BullMQ job had already become terminal, the execution record could remain `running` until the slow stuck-execution cleanup ran.

**Fix:** `src/services/execution-worker.ts` now scans stale `running` records older than the 120-second lease threshold, bounded to 100 per scan. It publishes a deterministic recovery job ID distinct from the original execution job ID, so a retained completed/failed queue job does not block recovery. The normal database lease claim remains authoritative; if a worker heartbeat has become fresh again, a recovery job cannot take ownership.

### 2. Worker could lose its lease between checking it and inserting a node

Previously, the engine checked worker lease ownership and then performed a separate `current_node_id` update and `node_executions` insert. A stale worker could theoretically lose its lease between those operations and still start a provider action after a recovery worker had taken ownership.

**Fix:** migration `0046_atomic_stale_execution_reconciliation.sql` adds `begin_node_execution`, which checks the current running execution and lease, updates `current_node_id`, and inserts the node execution transactionally. Production worker execution now calls this RPC before any non-approval node executor/provider call. A stale worker receives `false` and stops without starting the node.

### 3. Reclaimed execution needs a safe decision about in-flight side effects

A node left with `status='running'` after a crash may have performed an external side effect even if the worker did not persist its result. Re-running it automatically can duplicate emails, payments, CRM writes, or other provider actions.

**Fix:** migration `0046` adds `reconcile_stale_execution`, which locks the execution row and returns one of three explicit outcomes:

- `safe_to_resume`: no node is currently in flight; execution may resume using durable successful/skipped checkpoints.
- `ambiguous_failed`: one or more nodes were in flight; the node(s) and execution are marked failed with `WORKER_CRASH_DURING_NODE` and `outcome=unknown`, without automatic provider retry.
- `lease_lost`: the recovery worker no longer owns the lease and must stop.

Both new RPCs are revoked from `public`, `anon`, and `authenticated`; only `service_role` can execute them.

## Regression coverage added

- `src/__tests__/47-stale-execution-recovery.test.ts` checks stale-running scans, atomic node-start fencing, explicit recovery outcomes, and ambiguous side-effect handling.
- `supabase/tests/0046_stale_execution_recovery.sql` checks wrong-lease rejection, valid-lease node creation, safe resume with no in-flight node, atomic ambiguous failure for an in-flight node, and lease-loss rejection.
- `package.json` local `test:db` command and `.github/workflows/ci.yml` disposable database job now execute the new SQL test after applying migrations.
- `scripts/verify-production.mjs` now checks the recovery scan and atomic RPCs are present.

## Verification actually performed

| Check | Result |
|---|---|
| Production static verifier | Passed |
| OpenAPI generated inventory | Passed, 65 paths / 93 operations |
| TypeScript/TSX syntax transpilation | 260 files, zero syntax diagnostics |
| CI YAML parse | Passed with PyYAML |
| ZIP integrity | Passed after packaging |
| Full Bun test suite | Not run — Bun unavailable |
| PostgreSQL migration/integration test | Not run — `psql`, Supabase CLI, and Docker unavailable |
| Full semantic TypeScript check | Not run in this pass; project dependencies are absent |
| Next.js production build / ESLint | Not run — dependencies/tooling absent |

## Important limitation

The SQL integration test is implemented and wired into the disposable-database CI path, but it has **not** executed in this environment. This pass is not release-certified until CI runs the migration and SQL regression test successfully, followed by the dependency-backed full test/build pipeline.

No live Supabase connection was made. Migration `0046` has not been applied to a live database.
