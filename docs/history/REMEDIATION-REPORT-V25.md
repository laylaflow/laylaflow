# FlowPilot AI — v25 implementation and validation report

## What changed: actual invoice reconciliation, not another standard-rate pricing patch

The prior ledger's monetary amount remains a **standard-rate per-run estimate**. This release adds a separate ingestion and reconciliation path for **actual provider invoice line amounts**, because negotiated pricing, discounts, provider-specific processing tiers, rounding, credits, and third-party hosting markups cannot be accurately reconstructed from a generic token-rate catalog alone.

### Implemented

- Added migration `0043_ai_provider_invoice_reconciliation.sql`.
  - Creates `ai_provider_invoice_lines`, separate from the estimated per-run ledger.
  - Stores invoice line amount as integer USD micro-dollars; negative values support credits/adjustments.
  - Supports arbitrary normalized provider keys, invoice period, model/usage type and optional quantity/unit.
  - Enforces organization foreign keys, uniqueness on `(org_id, provider, invoice_id, line_item_id)`, RLS, and no direct `anon`/`authenticated` access.
  - Adds an atomic/idempotent import RPC and a provider/period reconciliation RPC.
- Added `src/lib/ai-invoice-csv.ts`.
  - Strict CSV parser; validates the entire file before database writes.
  - 2 MB / 5,000-line limits, duplicate row detection, strict USD amounts to six decimal places, valid periods, and column checks.
  - Converts decimal USD to exact integer micro-dollars without floating-point currency arithmetic.
- Added owner/admin API `GET/POST /api/v1/ai/governance/invoices`.
  - Tenant scope comes from the authenticated organization context, not from user input.
  - Database import is one transaction; duplicate line IDs are safe to re-import.
- Extended the AI Governance UI with CSV template download, file import, actual invoice totals, standard-rate estimate totals, variance, invoice/line counts, and unpriced run counts.
- Documented the normalized export contract and interpretation in `docs/AI_INVOICE_RECONCILIATION.md`.
- Updated CI to run both the pricing and invoice CSV runtime checks in normal quality and release-readiness jobs.
- Added runtime CSV tests, Bun regression tests, production verifier checks, and disposable PostgreSQL SQL tests in `supabase/tests/0043_ai_provider_invoice_reconciliation.sql`.
- Regenerated OpenAPI inventory: **65 paths / 93 operations**.

### How actual invoice reconciliation works

The feature intentionally requires a provider billing export to be normalized to the documented CSV schema. Provider export schemas vary; the system does not pretend a universal CSV parser can safely infer all vendor formats. The uploaded line amount is treated as the actual amount reported by that invoice. The dashboard compares provider-period totals with per-run catalog estimates. It does **not** invent a per-run allocation where the provider invoice has no request-level identifiers.

Only USD imports are accepted. Non-USD exports must be converted under a documented finance FX policy before import. Include relevant AI usage, cache, processing-tier, negotiated-rate, third-party hosting and credit lines from the provider invoice; exclude unrelated services unless your accounting policy deliberately includes them.

## Verification actually performed

| Check | Result |
|---|---|
| Standalone normalized-invoice CSV runtime checks | Passed |
| Existing AI pricing/cache runtime checks | 25/25 passed |
| Strict semantic TypeScript check for dependency-free CSV parser | Passed |
| TypeScript/TSX syntax transpilation | 257 files; zero syntax diagnostics |
| Production static verification | Passed |
| OpenAPI generation/check | Passed; 65 paths / 93 operations |
| ZIP integrity | To be checked after packaging |

## Release blockers still not cleared

- Full project semantic typecheck was attempted and **failed with 624 diagnostics**, predominantly missing installed packages/types (`next`, React, `bun:test`, `@types/node`, `bullmq`, `ioredis`, etc.). The changed dependency-free CSV parser passes strict semantic typechecking; the new Bun test file's missing Node/Bun type declarations are part of the dependency failure. The environment has no `node_modules`.
- `npm run lint` failed because `eslint` is not installed.
- `npm test` failed because Bun is not installed.
- `npm run build` failed because Next.js is not installed.
- Dependency installation remains blocked by package-registry DNS `EAI_AGAIN`.
- The disposable PostgreSQL SQL regression script was added but **could not be executed** because PostgreSQL/Supabase CLI tooling is not installed in this environment. Therefore migration syntax, RLS behavior, transactional idempotency and runtime reconciliation still need a real local database run.

No live Supabase connection was made and no migration was applied to a live database. This is a substantive implementation of actual invoice reconciliation, but it is not represented as release-certified. Run migrations through review in a disposable local Supabase/PostgreSQL environment, execute the SQL test, install locked dependencies, and complete the full CI suite before release.
