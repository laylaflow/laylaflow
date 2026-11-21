# LaylaFlow v15 — Agent Action Crash/Recovery Contract Pass

## Scope
This pass extends local automated recovery-contract coverage for approved agent action execution. It does not connect to Supabase and does not apply migrations.

## Added
- `src/__tests__/42-agent-action-recovery-contracts.test.ts`
  - guarded single-claim ordering before provider invocation;
  - timeout and thrown provider errors remain ambiguous and non-retryable;
  - provider success plus failed finalization is surfaced as a do-not-retry outcome;
  - stale `running` claims become `unknown` with an interruption event;
  - organization-scoped reconciliation and bounded audit reads;
  - append-only ledger protections, including `TRUNCATE`.
- `scripts/verify-production.mjs` now requires the recovery-contract suite and reports its coverage as part of static verification.

## Verification performed
- `node scripts/verify-production.mjs`: PASS.
- Bun test suite: NOT RUN; Bun is not installed in this environment.
- PostgreSQL concurrency/fault-injection integration tests: NOT RUN.
- Typecheck and production build: NOT RUN in this pass.

## Important limitation
These are source-contract regression checks, not an executable PostgreSQL crash simulation. They verify the current route and migration invariants but do not prove runtime locking, transaction rollback, provider behavior, or exactly-once side effects. The current implementation deliberately favors at-most-once invocation and ambiguous `unknown` status over unsafe retries.

## Live infrastructure safety
No live Supabase connection was made. No migration was applied to live Supabase. The migration remains a local source file only.
