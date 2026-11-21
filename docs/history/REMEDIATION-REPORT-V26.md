# LaylaFlow AI v26 — exact financial precision fix

## Why this change was necessary

A review of v25 found that invoice reconciliation totals are PostgreSQL `bigint` integer micro-dollars, but the API converted them to JavaScript `Number`, and the UI formatted them by dividing by `1_000_000`. That is not exact for aggregate values above `Number.MAX_SAFE_INTEGER`. A finance dashboard must not silently round an invoice total or variance.

## Implemented

- Added `src/lib/money.ts` with `BigInt`-based parsing, exact comparison, and six-decimal USD formatting for integer micro-dollar amounts.
- Changed AI governance and invoice reconciliation API responses to serialize monetary micro-dollar values as decimal strings, preserving PostgreSQL `bigint` precision through JSON.
- Updated the AI Governance UI to format estimates, invoice totals, and variance using the exact money utility; variance coloring uses exact integer comparison rather than floating-point coercion.
- Added `scripts/test-ai-money.cjs` with regression cases for zero, one micro-dollar, negative credits, six-decimal amounts, values above `Number.MAX_SAFE_INTEGER`, trillion-dollar aggregate amounts, exact comparisons, and rejection of unsafe number inputs.
- Added the money test to the package CI command and both CI workflow jobs.
- Extended production verifier assertions and documented the API precision contract.
- Updated `CTO_AUDIT.md` with the specific defect and remediation.

## Verification actually run

| Check | Result |
|---|---|
| Exact money runtime checks | Passed, 13 assertions |
| Normalized invoice CSV runtime checks | Passed |
| AI pricing/cache runtime checks | Passed, 25/25 assertions |
| Strict semantic TypeScript check for `src/lib/money.ts` and `src/lib/ai-invoice-csv.ts` | Passed |
| Production static verifier | Passed |
| TypeScript/TSX syntax transpilation | 258 files, zero syntax diagnostics |
| OpenAPI generation/check | Passed, 65 paths / 93 operations |
| Full project semantic typecheck, ESLint, Bun suite, Next.js build | Not run successfully; required project dependencies/runtimes are not installed and package registry DNS previously failed |
| PostgreSQL migration/runtime tests | Not run; PostgreSQL/Supabase CLI is unavailable |

## Release status

This change fixes the specific monetary precision defect. It does **not** establish that the entire app builds or that migration `0043` passes on PostgreSQL. Those remain release gates and are not represented as passed. No live Supabase connection was made and no migration was applied to a live database.
