# FlowPilot AI v27 — invoice ingestion, exact-money transport, and release validation hardening

## What changed

### 1. Strict invoice CSV parsing

- Rejects trailing characters after a quoted CSV field and quotes embedded in unquoted fields.
- Requires timezone-qualified timestamps; date-only values remain interpreted as UTC midnight.
- Rejects invalid calendar dates, invalid time fields, and invalid timezone offsets instead of allowing JavaScript date rollover.
- Caps parser diagnostics to 20 to avoid large malformed uploads generating unbounded error arrays.
- Keeps all-or-nothing import behavior: any invalid row rejects the entire file.

### 2. Bounded upload body parsing

Added `src/lib/request-body.ts`. The invoice import endpoint now reads request bytes through a stream with a hard size ceiling before JSON parsing, checks declared content length early, and rejects invalid UTF-8. The CSV itself remains capped at 2 MB and 5,000 data lines.

### 3. Exact monetary values across PostgreSQL/PostgREST/JavaScript

A further precision review found that converting a PostgREST-returned PostgreSQL `numeric`/`bigint` to `String` in JavaScript is too late if JSON parsing has already rounded a large JSON number.

- Migration `0044_ai_invoice_numeric_aggregates.sql` aggregates invoice amounts using exact PostgreSQL `numeric`, then returns monetary aggregates as decimal text.
- Migration `0045_ai_budget_money_text_rpc.sql` updates the AI usage summary to aggregate costs using `numeric` and return them as text. It adds a bounded recent-usage RPC that returns each run's cost as text rather than selecting the raw `bigint` column through PostgREST.
- The governance route now uses that organization-scoped, server-limited RPC.
- SQL regression coverage checks an invoice aggregate above signed `bigint` range and a per-run amount of `9007199254740993` micro-USD through both summary and recent-usage RPCs.

### 4. Real local database validation is now wired into CI

- Added `supabase/config.toml` for a disposable local Supabase project.
- Added a CI database-integration job that starts local Supabase, applies all migrations with `supabase db reset`, executes `supabase/tests/0043_ai_provider_invoice_reconciliation.sql` with `psql`, and stops the disposable stack.
- Added `workflow_dispatch` and `v*` tag triggers. Manual release-readiness is opt-in via an explicit boolean input, while version tags trigger it automatically. Previously, the release-readiness condition referred to manual dispatch and tags that were not configured as workflow triggers.
- Release readiness now depends on both quality checks and database integration.

## Checks actually executed in this environment

| Check | Result |
|---|---|
| Strict invoice CSV runtime tests | Passed, including malformed quoting and timestamp cases |
| Bounded request-body runtime tests | Passed, 4 cases |
| Exact USD money utility tests | Passed, 13 assertions |
| AI pricing/cache runtime tests | Passed, 25 assertions |
| Production static verifier | Passed |
| OpenAPI inventory | Passed, 65 paths / 93 operations |
| TypeScript/TSX syntax scan | 259 files, zero syntax diagnostics |
| Strict semantic TypeScript check for dependency-free invoice parser and body reader | Passed |
| Supabase config TOML parse | Passed |
| CI workflow YAML parse | Passed |
| Full project semantic typecheck | Attempted; failed with 629 diagnostics because project dependencies/type declarations are absent (`next`, React JSX types, `bun:test`, Node types, etc.). No `node_modules` directory is present. |
| Dependency installation | Blocked: npm registry DNS returns `EAI_AGAIN` |
| ESLint / full Bun suite / Next.js production build | Not run; ESLint, Bun, and Next.js are not installed |
| PostgreSQL migration/concurrency SQL test | Not run here; Supabase CLI, PostgreSQL client, and Docker are unavailable. The CI job is configured to run it but has not yet executed in this environment. |

## Safety boundary

No live Supabase connection was made and no migration was applied to a live database. Migrations `0044` and `0045` are source changes only until run through the reviewed migration process.

## Release status and remaining work

This pass fixes concrete correctness issues in the invoice and AI governance paths and adds a repeatable CI database gate. It does **not** certify the entire application or close every item in the broader CTO audit. The dependency-backed CI job and SQL migration test must actually pass before the release can be called verified. Other broader audit items—provider trigger lifecycle coverage, systematic AI evaluations/governance, richer operational alerting, workflow dry-run/debugging, and billing/entitlement enforcement—remain separate engineering work.
