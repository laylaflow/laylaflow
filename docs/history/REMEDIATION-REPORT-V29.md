# LaylaFlow AI v29 — workflow execution lifecycle hardening

## Scope

This pass focuses on the AI automation runtime: lease ownership, worker crash recovery, durable DAG checkpoints, and retry safety. It does not add business-page features.

## Implemented

### Concurrent worker lease validation

Added `scripts/test-execution-lease-concurrency.sh`. It creates a disposable workflow execution, starts two independent `psql` processes that claim the same execution concurrently, and asserts exactly one winner and one loser. It then verifies the database's stored lease owner is one of the two workers. The script cleans up its own fixtures and is wired into `npm run test:db` and the disposable Supabase CI job.

### Durable branch checkpoint recovery test

Expanded `supabase/tests/0046_stale_execution_recovery.sql` to include a persisted successful condition node, branch selection, and execution context. It asserts safe recovery preserves the durable checkpoint. Existing assertions cover atomic node-start lease fencing, wrong-worker rejection, ambiguous provider outcomes when a node was in flight, and stale-lease rejection.

### Bounded, side-effect-aware retries

Added `src/services/safe-node-retry.ts` and integrated it into the workflow execution engine. The prior engine persisted retry metadata but did not actually retry nodes through a generic retry loop.

- Only HTTP `GET`, `HEAD`, and `OPTIONS` are eligible for automatic retry.
- `POST`, `PUT`, `PATCH`, `DELETE`, AI provider calls, email sends, and other potentially side-effecting operations are not automatically retried by this wrapper.
- Retryable failures receive up to three retries with bounded exponential backoff.
- Cancellation during backoff prevents another provider attempt.
- Cumulative duration and actual retry count are recorded.
- Added Bun tests and a dependency-light Node runtime test script; the latter runs in CI without importing the app graph.

This is intentionally conservative. A generic `retryable: true` flag is not proof that an external side effect did not happen.

## Verification actually performed

| Check | Result |
|---|---|
| Production static verifier | Passed |
| OpenAPI inventory check | Passed — 65 paths, 93 operations |
| AI pricing/cache runtime checks | Passed — 25/25 |
| Invoice CSV runtime checks | Passed |
| Exact monetary arithmetic | Passed — 13 assertions |
| Bounded request-body runtime checks | Passed — 4 cases |
| New safe retry runtime checks | Passed — 4 scenarios |
| Strict isolated TypeScript check for retry helper | Passed |
| TypeScript/TSX syntax transpilation | 262 files, zero syntax diagnostics |
| CI YAML parsing and concurrency shell syntax | Passed |

## Remaining blockers

The full Bun suite did not run (`bun` is unavailable). ESLint did not run (`eslint` is unavailable). Full project typecheck fails because dependencies/type declarations such as Next.js, Node, and Bun are missing. The production build did not run because Next.js is unavailable. Database integration tests did not run because the Supabase CLI, `psql`, and Docker are unavailable. This includes the newly added concurrent-lease test: it is configured for CI, but it has not yet been observed passing against PostgreSQL.

No live Supabase connection was made, and no migration was applied to a live database. This archive is not release-certified until the dependency-backed suite and disposable PostgreSQL integration tests pass.
