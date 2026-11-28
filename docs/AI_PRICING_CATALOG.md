# LaylaFlow AI pricing catalog

- **Catalog version:** `laylaflow-usd-standard-2026-11-07-v5` (immutable historical identifier retained so existing reservations and invoice reconciliation continue to resolve the exact pricing snapshot)
- **Reviewed:** 2026-11-07
- **Implementation:** `src/services/ai-pricing.ts`
- **Persistence:** integer micro-USD in `ai_budget_reservations.estimated_cost_microusd`; catalog version stored per reservation.

## Standard public list rates

Rates below are USD per 1,000,000 tokens, for standard first-party API inference. The calculator uses exact model IDs/aliases only and refuses to guess for an unlisted model.

| Provider | Model ID | Input | Output | Notes |
|---|---|---:|---:|---|
| OpenAI | `gpt-6-astra` | $10.00 | $50.00 | Cached input $1.00; 30-minute/12-hour cache writes $12.50/$25.00. Above 272,000 input tokens: $20.00 input / $75.00 output. |
| OpenAI | `gpt-6.1-sol` | $2.00 | $10.00 | Cached input $0.10; 30-minute/12-hour cache writes $2.50/$5.00. Above 272,000 input tokens: $4.00 input / $15.00 output. |
| OpenAI | `gpt-6.1-terra` | $1.00 | $5.00 | Cached input $0.05; 30-minute/12-hour cache writes $1.25/$2.50. Above 272,000 input tokens: $2.00 input / $7.50 output. |
| OpenAI | `gpt-6-luna` | $0.10 | $0.50 | Cached input $0.01; 30-minute/12-hour cache writes $0.125/$0.25. Above 272,000 input tokens: $0.20 input / $0.75 output. |
| OpenAI | `gpt-4o` | $2.50 | $10.00 | Standard text-token rates. |
| OpenAI | `gpt-4o-2024-08-06` | $2.50 | $10.00 | Pinned snapshot. |
| OpenAI | `gpt-4o-2024-11-20` | $2.50 | $10.00 | Pinned snapshot. |
| OpenAI | `gpt-4o-mini` | $0.15 | $0.60 | Standard text-token rates. |
| OpenAI | `gpt-4o-mini-2024-07-18` | $0.15 | $0.60 | Pinned snapshot. |
| OpenAI | `gpt-4.1-mini` | $0.40 | $1.60 | Standard text-token rates. |
| OpenAI | `gpt-4.1-mini-2025-04-14` | $0.40 | $1.60 | Pinned snapshot. |
| OpenAI | `text-embedding-3-small` | $0.02 | $0.00 | Embedding usage is counted as input tokens. |
| OpenAI | `text-embedding-3-large` | $0.13 | $0.00 | Embedding usage is counted as input tokens. |
| OpenAI | `text-embedding-ada-002` | $0.10 | $0.00 | Legacy embedding model. |
| Anthropic | `claude-sonnet-5-5` | $2.00 | $10.00 | Current Sonnet model; cache reads $0.10 / MTok. |
| Anthropic | `claude-haiku-5-5` | $0.10 | $0.50 | Prompts over 100,000 tokens use $0.50 input / $2.50 output rates. |
| Anthropic | `claude-sonnet-5` | $2.00 | $10.00 | Previous Sonnet model. |
| Anthropic | `claude-sonnet-4-6` | $3.00 | $15.00 | Legacy but currently active model. |
| Anthropic | `claude-opus-5-5` | $4.00 | $20.00 | Cataloged for custom model selection; cache reads $0.20 / MTok. |
| Anthropic | `claude-sonnet-4-20250514` | $3.00 | $15.00 | Historical model ID retained for ledger interpretation; retired on the Claude API. |
| Anthropic | `claude-sonnet-4-5` | $3.00 | $15.00 | Historical alias retained for existing ledger rows; model is deprecated. |
| Anthropic | `claude-sonnet-4-5-20250929` | $3.00 | $15.00 | Historical snapshot retained for ledger interpretation. |
| Anthropic | `claude-haiku-4-5` | $1.00 | $5.00 | Standard listed rate. |
| Anthropic | `claude-haiku-4-5-20251001` | $1.00 | $5.00 | Pinned snapshot. |
| Anthropic | `claude-opus-4-5` | $5.00 | $25.00 | Historical/current legacy model rate. |
| Anthropic | `claude-opus-4-5-20251101` | $5.00 | $25.00 | Pinned snapshot. |
| Anthropic | `claude-sonnet-5-5` | $2.00 | $10.00 | Standard catalog rate; cached input $0.10, 5-minute cache writes $2.50, 1-hour cache writes $4.00. |
| Anthropic | `claude-haiku-5-5` | $0.10 | $0.50 | Prompts over 100,000 tokens use $0.50 input / $2.50 output; cache rates are explicitly cataloged. |
| Anthropic | `claude-sonnet-5` | $2.00 | $10.00 | Standard catalog rate; cache reads $0.20, 5-minute writes $5.00, 1-hour writes $8.00. |
| Anthropic | `claude-opus-5-5` | $4.00 | $20.00 | Standard catalog rate; cache reads $0.20, 5-minute writes $5.00, 1-hour writes $8.00. |
| Gemini | `gemini-3.5-flash-lite` | $0.30 | $2.50 | Standard catalog rate. |
| Gemini | `gemini-3.1-flash-lite` | $0.25 | $1.50 | Standard catalog rate. |
| Gemini | `gemini-3.1-pro-preview` | $2.00 | $12.00 | Inputs over 200,000 tokens use $4.00 input / $18.00 output. |

## Sources

- OpenAI model pricing and model lifecycle: <https://developers.openai.com/api/docs/pricing>, <https://developers.openai.com/api/docs/models>, <https://developers.openai.com/api/docs/deprecations>
- Anthropic model pricing and lifecycle: <https://platform.claude.com/docs/en/about-claude/pricing>, <https://platform.claude.com/docs/en/about-claude/model-deprecations>, <https://platform.claude.com/docs/en/about-claude/models/model-ids-and-versions>

## What the estimate does and does not mean

- Provider-reported input/output token counts are required for a priced run. If usage is absent or incomplete, the run is marked `usage_incomplete`; the token budget still charges the full reservation when provider usage is absent.
- A model absent from the exact-ID catalog is marked `unpriced_model`, not assigned a similar model's price.
- RAG embedding token usage is tracked separately from generation input/output and priced using its own embedding model.
- Estimates apply cache-read and cache-write rates only when the exact token categories and cache lifetime are available to the caller. The catalog now distinguishes OpenAI 30-minute/12-hour writes from Anthropic 5-minute/1-hour writes. Current provider usage extraction does not yet supply OpenAI write-lifetime token counts, so those categories remain unpriced until an exact count is supplied. Estimates still exclude batch/flex/fast processing tiers, regional/data-residency uplifts, negotiated discounts, provider-side tool fees, taxes, and cloud-provider markups. They are **not provider invoices**.
- For custom provider gateways, local models, or other vendors without an exact rate card, monetary cost remains unpriced while applicable organization token reservations still apply.

## Maintenance procedure

1. Check the provider's official pricing and model-deprecation pages before each release that changes model options or provider integrations.
2. Add or change exact model IDs and rates in `src/services/ai-pricing.ts`; update the catalog version and review date.
3. Add runtime assertions to `src/__tests__/45-ai-cost-accounting.test.ts` and update this document in the same change.
4. Keep historical model rates only for interpreting existing reservations. Do not route new requests to retired models.
5. Run the full unit suite, semantic typecheck, production build, and PostgreSQL migration/integration tests before release.


## Prompt-cache accounting (catalog v2 extension)

The ledger records OpenAI cached input tokens and Anthropic cache-read, 5-minute cache-write, and 1-hour cache-write tokens when provider usage payloads expose them. The pricing calculator additionally supports explicit OpenAI 30-minute and 12-hour cache-write counts, but the standard OpenAI usage adapter does not yet extract those counts from provider responses. Rates are applied only where this catalog has explicit rates. If a provider reports cache usage for a model whose cache rate is not explicitly cataloged, the run is marked `usage_incomplete` rather than charging the uncached rate as though it were exact. Anthropic aggregate cache-write usage without a lifetime breakdown is also not priced. The estimate remains standard-rate, not invoice reconciliation.
## Monetary calculation precision

The runtime converts catalog decimal rates into exact base-10 integer ratios and performs token-rate multiplication and summation with BigInt. It rounds the combined result upward once to the nearest micro-USD. It does not use binary floating-point arithmetic for monetary totals. Catalog entries must use ordinary decimal literals (for example, `0.3`, not a binary-float expansion such as `0.30000000000000004`). Values beyond JavaScript's safe integer range remain explicitly `usage_incomplete` rather than being serialized as an imprecise amount.

## Phase 1 accounting implementation note

The November 2026 implementation uses exact base-10 rational arithmetic for token-rate multiplication and aggregation. The final total is rounded upward once into integer micro-USD; binary floating-point accumulation is not used for monetary totals. A regression test covers the fractional Anthropic cached-input rate that previously could round 3 micro-USD to 4. The catalog remains a standard-rate estimator. It does not turn provider invoice totals into per-request actual costs where the provider export lacks a stable request-level identifier.


## 2026-11-06 pricing correction

The current Anthropic pricing table lists Claude Sonnet 5.5 cache hits at $0.10/MTok and Claude Opus 5.5 cache hits at $0.20/MTok. Catalog v4 uses those exact rates; the prior v3 entries were double the published cache-read prices. Cache-write rates remain $2.50/$4.00 for Sonnet 5.5 and $5.00/$8.00 for Opus 5.5. Source: https://platform.claude.com/docs/en/about-claude/pricing.


## 2026-11-07 OpenAI catalog expansion

Catalog v5 adds exact standard-tier entries for `gpt-6-astra`, `gpt-6.1-sol`, and `gpt-6.1-terra`, including the documented 272K long-context rate change, cached-input rates, and separate 30-minute/12-hour cache-write prices. GPT-6 Luna's cache-write fields are now represented with the correct OpenAI lifetime names instead of Anthropic's 5-minute/1-hour names. The estimator subtracts OpenAI cache-read/write token categories from uncached prompt tokens and rejects category totals that exceed reported prompt tokens. Anthropic's distinct 5-minute/1-hour accounting remains unchanged.

Official sources: <https://developers.openai.com/api/docs/pricing> and the model pages for <https://developers.openai.com/api/docs/models/gpt-6-astra>, <https://developers.openai.com/api/docs/models/gpt-6.1-sol>, and <https://developers.openai.com/api/docs/models/gpt-6.1-terra>. This is a standard-rate catalog update, not invoice reconciliation.


## Extended cache-write persistence

The budget reservation ledger now has separate durable fields for 30-minute and 12-hour cache-write token counts in addition to cache reads and Anthropic 5-minute/1-hour cache writes. The shared usage extractor accepts explicit normalized fields `cache_write_30m_input_tokens` and `cache_write_12h_input_tokens`; the pricing calculator applies the corresponding catalog rates, and finalization stores them through `finalize_ai_run_cost_v3`. Missing provider dimensions are not inferred. This is persistence and accounting support, not evidence that a provider actually reported those dimensions for a given request.


### 2026-11-07 — Native provider export adapters and explicit pricing profiles

- [x] Added an OpenAI Usage Dashboard Cost CSV adapter for daily line-item rows. It retains project/organization/API source dimensions and intentionally sets request_id to null because this aggregate cost export does not expose a stable per-request ID.
- [x] Added an Anthropic Organization Cost API row adapter. It converts the API's USD-cent decimal amounts into integer micro-USD, retains model, inference geography, workspace/cost/token type dimensions, and retains list-price amount separately as metadata; net amount is the amount imported into actual cost totals. Priority commitments are not fabricated from this endpoint.
- [x] Added owner/admin invoice API formats `openai_cost_csv` and `anthropic_cost_json`, retaining the normalized CSV import path. Both adapters require caller-supplied invoice identity and service period.
- [x] Added exact signed micro-USD export-total validation. When `expectedExportTotalUsd` is supplied, import is rejected if mapped lines do not equal the independent export subtotal. This check must compare like-for-like report scope (not a whole invoice containing separately billed items absent from the export).
- [x] Added versioned explicit rate-profile overrides to the pricing estimator. A profile's ID/version is included in pricingVersion; invalid profile rates fail closed. This enables exact regional, service-tier and negotiated rates when a trusted profile is supplied.
- [x] Third-party provider, tax, fee, credit, refund, discount and adjustment line items continue through the generic normalized importer with append-only unique invoice-line identities; Anthropic list_amount is retained as metadata and is not added to net actual cost, preventing gross+net double counting.
- [x] Added regression tests for OpenAI CSV mapping, Anthropic cost rows, native API format wiring, exact export totals, credits and versioned negotiated rate overrides.
- Changed files: `src/lib/ai-provider-export-mappers.ts`, `src/app/api/v1/ai/governance/invoices/route.ts`, `src/services/ai-pricing.ts`, `src/__tests__/46-ai-invoice-reconciliation.test.ts`.
- Commits: `feb8cef`, `fb63465`, `003b882`, `6604c85`, `648a469`, `e6272c1`, `6a6094e`, `99fcc63`, `dce4984`, `2aa6f06`, `da65e86`.
- Verification boundary: tests authored but not executed; no real OpenAI/Anthropic account exports have been supplied. The native adapters support aggregate export rows only and cannot produce request-level matching where source data lacks request IDs. Anthropic Priority Tier commitment fees, invoice taxes/credits and any third-party cloud markups must be imported from the corresponding invoice/billing line sources, not inferred from Cost API rows.
- Remaining: persist and select organization-specific effective-dated pricing profiles in the budget settlement path; validate exact native column/schema variants against sanitized real exports; test import + reconciliation SQL against disposable PostgreSQL/Supabase; reconcile a real export subtotal and full invoice including out-of-band adjustments; verify third-party provider invoice mapping and no double-counting with real billing examples.


### 2026-11-07 — Native export precision and disposable SQL coverage

- [x] Replaced binary floating-point provider amount conversion with bounded decimal parsing and BigInt scaling/rounding to integer micro-USD for both USD OpenAI exports and cents-denominated Anthropic Cost API rows.
- [x] Added a transactional disposable-database SQL test for migration 0060 covering exact request matches, zero-match/unmatched lines, multiple-match/ambiguous lines, credits and total unallocated arithmetic.
- [x] Wired `supabase/tests/0063_ai_invoice_match_classification.sql` into the existing local-only `test:db` script after migration reset. This does not run CI or connect hosted Supabase.
- [x] Corrected native CSV parsing to handle actual LF/CRLF line endings, quoted fields and UTF-8 BOMs; added malformed row-width regression coverage.
- Changed files: `src/lib/ai-provider-export-mappers.ts`, `src/__tests__/46-ai-invoice-reconciliation.test.ts`, `supabase/tests/0063_ai_invoice_match_classification.sql`, `package.json`.
- Commits: `8bdcafd`, `dc89976`, `d7107b8`, `a83b206`, `415f817`, `979bd47`.
- Verification: the SQL test is authored and wired but has not been run against disposable PostgreSQL in this session. No real provider export was available, so native schemas and totals remain unvalidated against an account export.


### 2026-11-07 — Organization pricing registry and native export expansion

- [x] Added an append-only organization pricing profile registry with exact provider/model/region/processing-tier/rate-type scope, immutable profile versions, effective timestamps, bounded numeric rates, and service-role-only database access.
- [x] Added an owner/admin API at `/api/v1/ai/governance/pricing-profiles` and an AI Governance settings form to create and inspect organization pricing versions. Profiles are never edited in place; a later version with a later effective start supersedes the prior version for future runs while historical runs retain the selected catalog/profile version.
- [x] Settlement now looks up the organization profile using reservation creation time and exact scope. Regional/tier-scoped usage fails closed if no exact profile exists. Cache and long-context rates required by actual usage must be present in the profile; standard catalog rates are not silently mixed into negotiated dimensions.
- [x] Embedding models can select a separate OpenAI pricing profile, and both profile versions are included in the persisted pricing version. Missing profile lookup errors block finalization rather than silently using a potentially incorrect rate.
- [x] Provider response usage extraction now retains explicit region, service-tier and rate-type dimensions when present on usage or response metadata.
- [x] Added native OpenAI Organization Costs API JSON mapping in addition to the Usage Dashboard Cost CSV mapping. API response daily buckets, Unix timestamps, amount.value, currency, line item, project, API source and key dimensions are preserved. Rows without request IDs remain aggregate/unallocated.
- [x] Anthropic Analytics Cost rows now preserve service tier, speed, context window, product, geography, workspace and token type. Net amount is imported once; list amount is metadata only. The adapter records that discounts are already included in the cost amount and credits are not, avoiding a second addition of list price or the same discount.
- [x] Added third-party provider invoice regression coverage for signed usage, provider markups, discounts and credits. Generic normalized invoice imports preserve provider identity and signed billing categories.
- [x] Added disposable SQL coverage for historical and latest effective pricing versions, exact regional/tier matches, no wildcard fallback, duplicate effective starts and immutable rows; wired it into the local DB test script.
- Changed files: `supabase/migrations/0063_ai_organization_pricing_profiles.sql`, `supabase/tests/0064_ai_organization_pricing_profiles.sql`, `src/app/api/v1/ai/governance/pricing-profiles/route.ts`, `src/services/ai-budget.ts`, `src/services/ai-pricing.ts`, `src/lib/ai-provider-export-mappers.ts`, `src/app/api/v1/ai/governance/invoices/route.ts`, `src/components/settings/ai-governance-page.tsx`, `src/__tests__/46-ai-invoice-reconciliation.test.ts`, `package.json`.
- Verification boundary: test coverage is authored and wired but not executed. This environment has no local repository checkout, Supabase CLI, disposable PostgreSQL server, Docker, or Bun runtime available to run the suite. No hosted Supabase account/project was connected. No real sanitized OpenAI or Anthropic export was supplied; provider totals and invoice-level adjustments therefore remain unvalidated against actual account billing records.
- Remaining Section 1 blockers: execute migration reset and SQL/runtime tests against disposable local infrastructure; validate exact CSV/JSON column and response variants against sanitized real OpenAI and Anthropic exports; reconcile OpenAI dashboard/API export subtotals and Anthropic Analytics cost totals to the actual invoice including separately billed priority commitments, credits, taxes and adjustments; validate negotiated profile rates against actual contracts/invoices; verify third-party provider invoice sources and ensure discounts/credits are not repeated when the provider report amount already includes them; propagate explicit region/tier metadata from every provider request configuration where the provider response does not report it; extend pricing profiles to any additional provider/SKU dimensions not covered by current token estimator.


### 2026-11-07 — Settings UI and pagination safeguards

- [x] AI Governance now exposes the organization pricing profile registry: create immutable effective-dated versions and inspect the active/history rows by provider, model, region, processing tier and rate type.
- [x] AI Governance invoice import now supports normalized CSV, OpenAI Cost CSV, OpenAI Organization Costs API JSON and Anthropic Organization Analytics Cost JSON. Native imports collect invoice ID, inclusive start/exclusive end dates, and optional expected export subtotal; a mismatch rejects the import.
- [x] Native API adapters reject paginated reports when `has_more=true`; incomplete first pages can no longer be imported as complete invoice totals. Users must combine all provider pages before importing.
- [x] OpenAI daily CSV rows with a date-only start derive a one-day UTC bucket instead of incorrectly stretching to the entire invoice period. Native report buckets are validated to remain inside the supplied service period.
- [x] Strict timestamp parsing rejects malformed calendar dates and out-of-range UTC offsets. Native amount parsing remains decimal/BigInt-based and signed.
- Changed UI/API/test files: `src/components/settings/ai-governance-page.tsx`, `src/app/api/v1/ai/governance/invoices/route.ts`, `src/lib/ai-provider-export-mappers.ts`, `src/__tests__/46-ai-invoice-reconciliation.test.ts`.
- Latest implementation commits include `3485513`, `f476c64`, `c000ebb`, `be3958b`, `2d134ee`, `a67c2c7`, `93fb794`.
- Verification remains pending: tests are authored but not executed. Real sanitized exports and all-page provider reports are still required to validate actual totals, discount/credit treatment, separately billed priority commitments, and invoice-level reconciliation.

### 2026-11-07 — Final pricing and invoice safeguards in this continuation

- [x] Pricing-profile settings now expose long-context threshold, long-context input/output, and long-context cache-read/cache-write rates alongside standard/cache rates.
- [x] The estimator requires explicit negotiated rates for every billed dimension used by the run, including long-context and cache dimensions; it does not silently mix negotiated base rates with standard cache/long-context prices.
- [x] Embedding SKUs can resolve a separate organization pricing profile; the settlement stores both selected profile versions in the pricing version string.
- [x] Organization profile versions use append-only effective starts. A newer version supersedes older versions for later runs without mutating historical profile rows; duplicate effective starts for the same exact scope are rejected.
- [x] OpenAI CSV mapping validates USD currency and keeps project/user/key/API-source dimensions. Native report timestamps and service-period boundaries are strictly validated.
- [x] Third-party invoice line regression covers signed provider usage, markups, discounts and credits. Anthropic amount remains the net discounted amount, list_amount remains metadata, and credits are explicitly not included in the Cost API amount.
- Changed latest files: src/components/settings/ai-governance-page.tsx, src/services/ai-pricing.ts, src/services/ai-budget.ts, src/lib/ai-provider-export-mappers.ts, supabase/migrations/0063_ai_organization_pricing_profiles.sql, supabase/tests/0064_ai_organization_pricing_profiles.sql, src/__tests__/46-ai-invoice-reconciliation.test.ts.
- Verification status unchanged: test code is authored and wired but no Bun/PostgreSQL/Supabase CLI/Docker runtime is available in this execution environment. No tests are claimed as passing; no hosted Supabase account was connected. Real sanitized provider exports remain unavailable.

### 2026-11-07 — Pricing scope propagated through all governed provider paths

- [x] OpenAI-compatible and Anthropic agent provider responses now retain region, service tier and rate-type metadata. ReAct aggregation fails usage accounting closed if successive iterations report inconsistent pricing scopes.
- [x] Agent run audit passes the selected pricing scope into durable budget settlement.
- [x] RAG embedding responses preserve their own pricing scope; RAG settlement is marked usage-incomplete if embedding and completion scopes differ or embedding usage is unavailable.
- [x] Knowledge-base ingestion aggregates scope across all document chunks and fails usage accounting closed if the chunks have different pricing scopes.
- [x] Workflow generation, workflow explanation, execution diagnosis, knowledge ingestion, RAG, Agent Playground, managed integrations and workflow/custom connector AI paths pass pricing scope metadata into budget settlement.
- [x] Pricing lookup now explicitly reports when active regional/tier/rate-type profiles exist but the provider response omitted required dimensions. Settlement refuses to fall back to a default or standard rate in that situation.
- Changed latest files: src/services/ai-orchestrator.ts, src/services/rag-service.ts, src/services/knowledge-base-ingestion.ts, src/services/agent-run-audit.ts, src/app/api/v1/ai/agent/run/route.ts, src/app/api/v1/knowledge-base/route.ts, src/app/api/v1/ai/rag/query/route.ts, src/app/api/v1/ai/workflows/explain/route.ts, src/app/api/v1/ai/workflows/generate/route.ts, src/app/api/v1/ai/executions/debug/route.ts, src/services/ai-budget.ts, supabase/migrations/0063_ai_organization_pricing_profiles.sql, supabase/tests/0064_ai_organization_pricing_profiles.sql.
- Verification: source regression tests and disposable SQL tests are authored/wired but not executed. Real provider response metadata and invoice exports still require sanitized account data. If a provider does not expose region/tier, an explicit trusted server-side request configuration is still required; it must not be inferred from a model name or guessed from a URL.

### 2026-11-07 — Final scope-attribution completion and fail-closed behavior

- [x] Added provider region/service-tier/rate-type extraction to agent model responses, RAG embeddings, knowledge-base ingestion, managed integrations, and workflow/custom connector AI execution. Multi-iteration and multi-chunk operations require consistent pricing scope; mixed scopes are marked usage-incomplete.
- [x] Passed those dimensions through agent audit, RAG, knowledge-base, workflow generation/explanation, execution diagnosis and shared budget finalization.
- [x] Pricing lookup now signals scope_required if active region/tier/rate-type profiles exist but required provider metadata is missing, even if a default/null-scope profile also exists. This prevents silently selecting a default rate for an unknown billing context.
- [x] Explicit standard/default provider tiers can still use the standard catalog when no exact organization profile exists; region-specific or negotiated tiers require an exact organization profile.
- [x] Disposable SQL coverage now tests a default profile alongside a regional/processing-tier override and verifies missing metadata does not fall back to the default profile.
- Remaining metadata limitation: where a provider does not return region/tier/rate type, a trusted server-side request configuration must supply it. LaylaFlow must not infer billing region from model names or arbitrary provider URLs. Real provider response and invoice validation remains pending.

### 2026-11-07 — Anthropic Analytics Cost snapshot finalization

- [x] Anthropic native JSON import now retains the provider data_refreshed_at timestamp on every mapped line and rejects reports with missing/invalid freshness metadata, incomplete pagination, or stale snapshots.
- [x] Final Anthropic Analytics Cost imports are gated until at least seven days after the exclusive service-period end, and require a provider refresh timestamp from the previous 24 hours. This avoids importing provisional monthly totals that the provider may still revise.
- [x] Anthropic amounts are treated as net of discounts and before credits; list_amount is stored as metadata only. Priority Tier commitment fees remain separate invoice charges because they are excluded from Analytics Cost amount/list_amount.
- Verification: the freshness and pagination gates have regression assertions, but the runtime tests and a real sanitized Anthropic report have not been executed/validated.

### 2026-11-07 — Provider API response compatibility

- [x] OpenAI Organization Costs API mapping follows the official daily bucket response shape: Unix start/end timestamps, result amount.value/currency, line item, project, API key, user and API source; service-tier, batch, quantity and quantity-unit dimensions are retained where present. Pagination is rejected unless all pages have been combined.
- [x] Anthropic Analytics Cost JSON mapping supports both the newer flattened rows (cost/group) and legacy bucketed Cost Report rows (data[].results), carrying each bucket's exclusive UTC start/end boundaries into the mapped lines.
- [x] Anthropic reports require data_refreshed_at and a fresh complete snapshot; final imports are gated beyond the provider's approximate seven-day revision window.
- [ ] Validate both Anthropic response variants and OpenAI CSV/Costs API outputs against real sanitized organization exports; documentation-backed adapters are not a substitute for actual invoice reconciliation evidence.


## Verification still required — 2026-11-07

- Organization profiles and provider-scope propagation are implemented, but profile selection has not yet been exercised against the disposable PostgreSQL database or the full runtime budget-settlement paths.
- Provider-reported region/tier/rate type are preserved when present. Where absent, an explicit trusted server-side request configuration is still required; a model name, arbitrary URL, user-supplied request field or assumed provider default is not an acceptable source.
- Negotiated and regional profile values must be checked against actual contracts and invoice lines before being treated as verified prices.
- OpenAI CSV/Costs API and both Anthropic Analytics Cost JSON formats still require sanitized real account exports. Full invoice reconciliation additionally needs credits, refunds, taxes, fees and separately billed Priority Tier commitments.
- Third-party billing requires real native exports to verify product/SKU dimensions, markups, signed adjustments and no-double-count treatment.
- The local database test command now checks migration version uniqueness before reset. SQL/runtime tests remain unexecuted in this environment because Bun, Supabase CLI, Docker and psql are unavailable. No hosted Supabase project was connected.

## Trusted billing scope configuration — 2026-11-08

- [x] Provider response dimensions are checked for malformed values and conflicting aliases. A conflict prevents cost attribution rather than selecting one arbitrary value.
- [x] Server-managed provider pricing dimensions accept canonical `LAYLAFLOW_AI_<PROVIDER>_PRICING_<REGION|TIER|RATE_TYPE>` variables. The runtime also accepts the legacy `LAYLAFLOW_AI_*` names; when both are set, LaylaFlow-prefixed values win.
- [x] Tenant-owned OpenAI, Anthropic and Gemini API-key credentials can store optional trustedPricingRegion, trustedPricingTier and trustedPricingRateType in their encrypted credential payload. Owners/admins configure these in Settings → Credentials.
- [x] Workflow AI Agent, OpenAI completion, RAG, metered integration and custom-connector AI paths distinguish platform-managed keys from tenant credentials and caller-supplied BYOK keys. Deployment environment dimensions are not applied to tenant credentials or BYOK requests.
- [x] Provider-reported dimensions that disagree with trusted credential/deployment metadata fail closed; usage remains reserved and cost is marked incomplete instead of applying a potentially wrong price.
- [ ] Validate these values against actual provider account settings, regional processing configuration, negotiated contracts and invoice lines. Configuration support does not prove the configured value is correct.
- [ ] Run the relevant workflow, RAG, integration and agent settlement tests on disposable Supabase/PostgreSQL with real provider fixtures.

### 2026-11-08 — Enforce non-overlapping effective pricing periods

- [x] The organization pricing insert trigger now rejects any overlapping effective intervals for the same exact organization/provider/model/region/tier/rate-type scope. Intervals are half-open: adjacent versions may meet at a boundary without overlapping.
- [x] Historical-version SQL fixtures now use adjacent periods; a separate disposable SQL case attempts a different-start overlapping interval and requires rejection.
- [x] The owner/admin API maps this database conflict to a clear validation response; source regression coverage added.
- Commits: `49ea112` (database guard), `91923e5` (SQL regression), `9f2b6fe` (API conflict), `daf75a8` (API test).
- Verification: authored and committed; disposable PostgreSQL and application tests have not been executed here.
