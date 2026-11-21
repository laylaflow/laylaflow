# LaylaFlow AI — v23 implementation report

Date: 2026-10-29

## What was actually changed

### 1. Versioned USD cost accounting

- Added `src/services/ai-pricing.ts` and `docs/AI_PRICING_CATALOG.md` with an explicitly versioned standard-rate catalog, source links, reviewed date, exact model ID matching, and documented exclusions.
- Costs are calculated as integer micro-USD and stored in `estimated_cost_microusd`; the catalog version is persisted with each finalized reservation.
- Added standard rates for the supported OpenAI and Anthropic model IDs used by the application, including context-length tiers where the provider publishes different prices.
- Unknown model IDs are `unpriced_model`; absent/incomplete usage is `usage_incomplete`. The implementation does not guess a price for a similar model.
- Provider-reported input/output usage is required for a priced generation. RAG records embedding tokens separately and prices embeddings using the embedding model's rate.

### 2. Atomic ledger finalization and dashboard

- Added local migration `0041_ai_cost_accounting.sql` with input/output/embedding usage fields, estimated cost, pricing version, and explicit cost status.
- Added `finalize_ai_run_cost`, which atomically finalizes reservation state, token usage, and cost metadata; it rejects numeric costs for unpriced runs and rejects a `priced` status without a cost.
- Extended `get_ai_budget_usage` to return the day's priced cost, priced-run count, and unpriced-run count.
- Extended the AI Governance API and UI to show estimated USD cost, priced/unpriced counts, per-run input/output/embedding token details, and catalog version.

### 3. Budget coverage for previously missed provider calls

- Added shared budget reservations around knowledge-base document embeddings.
- Added budget and usage finalization for native OpenAI chat-completion/embedding operations and Anthropic message operations through `integration-manager`.
- Added budget checks for recognized direct OpenAI and Anthropic chat/embedding endpoints called through the generic custom REST connector. The request is bounded by a maximum output-token limit; a safe default is inserted if omitted.
- Missing provider usage retains the full reservation rather than charging zero. Failed/ambiguous calls keep their reservation conservatively.
- Existing supported workflow AI nodes and direct AI routes now pass provider-reported input/output/embedding usage into the same finalizer.

### 4. Retired model compatibility

- Added `src/services/ai-models.ts` to normalize known retired/deprecated OpenAI and Anthropic model IDs to current supported replacements for built-in AI execution.
- Updated model selectors and defaults to stop advertising known-retired model IDs. Attribution uses the normalized model ID so the cost calculation matches the model actually called.
- Removed unsupported temperature/top-p/top-k fields from normalized current Claude custom-connector requests.

### 5. Tests and repeatability

- Added `src/__tests__/45-ai-cost-accounting.test.ts` for pricing, context tiers, unpriced models, model normalization, reservation ordering, usage handling, and migration contracts.
- Added `scripts/test-ai-pricing.cjs`, included in the `ci` script, so pure pricing/model-compatibility calculations can be run under Node without Bun.
- Updated `scripts/verify-production.mjs` and `CTO_AUDIT.md`.

## Verification actually run

- `node scripts/verify-production.mjs` — **passed**.
- `node scripts/test-ai-pricing.cjs` — **11/11 runtime assertions passed** (run with the globally installed TypeScript module through `NODE_PATH`).
- TypeScript/TSX syntax transpilation — **254 files, zero syntax diagnostics**.
- OpenAPI inventory — **64 paths / 91 operations**, verifier passed.
- ZIP integrity — checked and passed after packaging.

## Validation that did not run

- `tsc --noEmit` **failed to complete successfully** because this workspace has no installed project dependencies/types (`next`, `bun:test`, `@types/node`, and others are missing). It emitted 622 dependency/type diagnostics; the changed-file scan showed no additional non-missing-dependency diagnostics, but that is not a substitute for a real typecheck.
- An npm dependency install was attempted but timed out; `node_modules` was not created.
- Bun tests, ESLint, Next.js production build, PostgreSQL migration execution, concurrent reservation tests against PostgreSQL, and live provider sandbox tests were not run.
- No live Supabase connection was made, and no migration was applied to any live database.

## Cost-accounting limitations (explicit)

This is versioned **standard-rate cost estimation**, not a provider invoice ledger. Cached-token/cache-write modifiers, batch/flex/fast tiers, regional processing uplifts, negotiated discounts, provider-side tool fees, tax, and cloud-provider markups are not fully reconciled. Models outside the exact catalog and arbitrary third-party gateways are left unpriced. Token budgets still apply where the call path is recognized.

## Required release gates

1. Install the repository's pinned dependencies with the project's supported Bun lockfile workflow.
2. Run the complete `ci` script, including semantic typecheck, Bun tests, lint, pricing runtime tests, and production build.
3. Apply migrations `0039`–`0041` only to a disposable local/test PostgreSQL/Supabase instance and run SQL/concurrency/integration tests there.
4. Run provider sandbox tests that compare recorded usage/cost estimates against actual usage payloads for each supported model and embedding path.
5. Add invoice reconciliation and exact cached-token/processing-tier pricing before presenting estimates as billing-grade charges.
