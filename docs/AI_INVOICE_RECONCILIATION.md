# AI provider invoice reconciliation

## What this feature proves

LaylaFlow keeps **per-run standard-rate estimates** in `ai_budget_reservations` and **actual provider invoice line amounts** in `ai_provider_invoice_lines`. The dashboard compares them by provider and billing period, and separately reports exact request-level matches, unallocated invoice charges, matched run estimates, and estimates that remain unmatched. Request IDs are captured from supported provider responses and stored on the existing budget reservation. No request ID is inferred from model, timestamp, or token counts.

The actual figure is the amount from the normalized invoice line, stored in integer USD micro-dollars. Negative amounts are allowed for provider credits/adjustments. Only USD is accepted so the application does not silently invent an exchange rate.

## Import procedure

1. Export the provider's billing/usage invoice for the period you want to reconcile.
2. Filter it to AI/API usage charges that should be compared to LaylaFlow's AI ledger. Include applicable AI cache, batch/priority processing, negotiated pricing, third-party hosting markups, and credits when those amounts are present in the invoice export. Do not include unrelated cloud services or taxes unless your finance team deliberately treats them as part of AI spend.
3. Download the CSV template from **Settings → AI Governance → Provider invoice reconciliation**.
4. Normalize the provider export to the template columns below. Provider exports differ, so the normalization is explicit rather than relying on fragile assumptions about every provider's CSV schema.
5. Upload the normalized CSV. The server validates the entire file before import; an invalid row rejects the whole file. Imports are idempotent on `(organization, provider, invoice_id, line_item_id)`.

## CSV columns

Required columns:

- `provider`: stable lower-case provider key such as `openai`, `anthropic`, `aws_bedrock`, `azure_openai`, `google_vertex`, or a key for a third-party gateway.
- `invoice_id`: provider invoice identifier.
- `line_item_id`: stable unique line ID within that invoice. Do not use the row number if the provider has a stable line identifier.
- `period_start`, `period_end`: ISO date or timezone-qualified timestamp (for example `2026-10-01T00:00:00Z`); timezone-less timestamps are rejected to prevent host-dependent interpretation. End must be after start. Use consistent period boundaries across all lines for an invoice.
- `currency`: `USD` only.
- `amount_usd`: signed USD amount with up to six decimal places. Credits can be negative.

Optional columns: `request_id`, `model`, `usage_type`, `quantity`, `unit`, `billing_category`, `region`, `tier`, `rate_type`, `description`, and `dimensions`. Use the exact provider request ID for the line item when the provider export supplies one. Lines with no matching request ID, or with an ambiguous match, remain unallocated. `billing_category` accepts `usage`, `credit`, `refund`, `tax`, `fee`, `adjustment`, or `discount` (defaults to `usage`). Use `region`, `tier`, and `rate_type` to preserve the provider's actual region, processing tier, and negotiated/standard rate class. `dimensions` is a JSON object with at most 30 bounded primitive values; it preserves provider-specific billing facts without guessing their meaning. Do not place API keys, prompts, customer data, or credentials in any column.

Limits: 2 MB per upload and 5,000 lines per import. The database enforces the organization boundary and uniqueness again, and the import is one transaction.

## Interpreting reconciliation

- **Actual billed (USD)**: sum of imported invoice line amounts for a provider and billing period.
- **Estimated (USD)**: sum of priced per-run estimates recorded in that provider/period.
- **Variance (USD)**: actual billed minus estimated. Positive means the invoice exceeds the modeled estimates; negative means it is lower.
- **Unpriced runs**: runs in the period whose model/usage could not be priced. These are not assigned fabricated zero-cost values.

A variance is a reconciliation signal, not proof of an individual request's charge. A line is allocated only when its request ID maps to exactly one reservation in the same organization, provider, and billing period. Missing or ambiguous matches remain unallocated; no fuzzy allocation is performed. A run may carry multiple provider request IDs when an agent performs multiple model calls.

## Operational prerequisite

Apply migrations through the normal reviewed migration process in a **disposable local Supabase/PostgreSQL environment first**. `supabase/config.toml` defines the local project; run `supabase start`, `supabase db reset`, then execute `supabase/tests/0043_ai_provider_invoice_reconciliation.sql` against the local database. The SQL test covers a uniquely matched request, an invoice line without a request ID, and matched versus unallocated amounts. The SQL test also verifies exact aggregation beyond PostgreSQL bigint range. Never point this test at a production database. This repository change has not been applied to a live database from this environment.

## Financial precision contract

All integer micro-dollar amounts returned by governance APIs are serialized as base-10 decimal strings. PostgreSQL `bigint` values must not be converted to JavaScript `Number` at API boundaries: aggregate invoice totals can exceed `Number.MAX_SAFE_INTEGER`, causing a silently incorrect variance. The UI formats and compares these values with `BigInt` and renders six fractional USD digits. Token counts and row counts remain ordinary numbers because they are bounded independently.

## Exact aggregate totals

Migration `0044_ai_invoice_numeric_aggregates.sql` sums money using PostgreSQL `numeric`, then returns aggregate money as decimal text (not a JSON number). Individual line items remain bounded integer micro-dollars, while sums across multiple imports can exceed the signed 64-bit range. The UI uses `BigInt`; monetary values must never pass through JavaScript `Number`. Migration `0045_ai_budget_money_text_rpc.sql` applies the same contract to the governance summary and recent per-run history.


## Extended normalized billing fields

The extended columns are stored as immutable invoice facts and participate in duplicate-import conflict detection. Preserve distinctions such as standard versus batch/flex/priority processing, cached versus uncached usage, regional endpoints, negotiated rates, and provider-specific SKU dimensions. If a provider export combines multiple request IDs in one line, do not split or guess attribution; leave `request_id` blank and let the amount remain unallocated until a defensible provider-supported mapping exists. Provider-native exports must be mapped and validated against a sanitized real export before claiming reconciliation coverage for that provider.

## Provider-native export guidance

### OpenAI API usage and cost export

For a monthly cost breakdown intended to reconcile to API consumption charges, use the OpenAI Platform Usage dashboard's **Cost data** export, grouped by **Line item**, with **Projects = All**, **CSV**, the invoice service-period boundaries in **UTC**, and a **1 day** interval. Include every billed organization/project and organization-level costs. The Activity export is useful for usage dimensions such as model, batch, and service tier, but the Cost data export is the source for billed cost amounts. OpenAI documents that detailed monthly API costs for Enterprise invoices issued from April 1, 2026 are obtained through this export flow.

The OpenAI organization Costs API returns daily aggregate buckets and optional grouping fields such as line item, project, API key, and API source. These are aggregate cost facts, not request-level invoice rows. Unless a provider-native record contains an exact request ID that maps uniquely to a LaylaFlow reservation, leave request_id empty; the amount must remain unallocated rather than being apportioned across runs. When the export spans multiple organizations, reconcile each organization separately and include organization-level charges.

Official references:
- https://help.openai.com/en/articles/20001072-exporting-monthly-usage-details-from-the-api-usage-dashboard
- https://developers.openai.com/api/reference/resources/admin/subresources/organization/subresources/usage/methods/costs

### Anthropic organization cost reports

Anthropic's organization Cost API provides daily USD cost breakdowns, with grouping such as workspace or description. Description grouping can include model and inference geography. The Cost API excludes Priority Tier costs; those must be tracked through the usage endpoint instead. Treat these organization/day aggregates as provider cost facts, not per-request invoice charges. Do not assign request IDs or split aggregate amounts among LaylaFlow runs without a provider-supported request-level mapping.

Official reference:
- https://platform.claude.com/docs/en/manage-claude/usage-cost-api

### Provider export acceptance checklist

For each provider, keep a sanitized original export and record the export source, organization/workspace, service period, timezone, currency, grouping dimensions, and any excluded charge classes. Map only fields that are actually present in the source. Confirm the normalized line totals against the provider's displayed report/invoice total before import. For line items without request-level IDs, expect unallocated actual cost; this is correct attribution behavior, not a failed match. Do not claim request-level invoice reconciliation is complete for a provider until a real sanitized export demonstrates the field mapping and the totals reconcile.

## Import response consistency

After a successful import, the POST route refreshes `get_ai_invoice_request_reconciliation`, the same request-level summary used by the GET route and governance UI. This avoids returning a count from the older period-only summary while the UI displays request-level matched and unallocated attribution. This is a response-consistency fix, not evidence that provider-native exports have been validated.


## Current evidence boundary

The normalized invoice importer preserves request IDs, provider, invoice/line identity, period, amount, model, usage type, billing category, region, tier, rate type, description and bounded provider-specific dimensions. Request-level matching is exact on organization, provider, request ID and billing period; zero or multiple candidate runs remain unallocated. Duplicate identities are idempotent only when every imported fact agrees; conflicting reimports are rejected. Credits, refunds, discounts, taxes, fees and adjustments remain separate signed invoice facts and are included in the actual invoice total.

Provider-native export mapping is not yet automatic: the current importer accepts the documented normalized CSV. Sanitized exports from the user's actual provider accounts are still required to validate native field mapping, invoice IDs, request-ID availability, cache/batch/priority tiers, negotiated pricing, regional rates, taxes/fees and third-party charges. Until those exports are supplied and reconciled, catalog estimates must not be described as actual billed amounts and this acceptance gate remains open.


## Provider export limitations that affect request matching

OpenAI's organization Costs API and monthly Cost data export are aggregated by daily time bucket and dimensions such as line item, project, API key, and API source; the documented cost result does not include an individual provider request ID. These rows can validate actual billed/consumed totals at the aggregate line-item level, but they cannot be truthfully attributed to a specific LaylaFlow run. Such rows must remain unallocated at request level rather than being assigned by timestamp, model, or token-count guesswork. OpenAI's Activity export is usage-oriented and can be grouped by model, batch, project, user, API key, or service tier, but it is not a substitute for the billed Cost export.

Anthropic's Console exports may provide model/user/request-count aggregates and gross/net spend, but aggregated reports likewise do not establish an exact provider request ID for every line. Exact per-run matching is only possible when the supplied provider export contains a stable request identifier that can be joined to a stored LaylaFlow provider request ID. Otherwise reconcile at provider/period/line-item level and disclose the unallocated amount.

Official references: [OpenAI monthly usage and cost exports](https://help.openai.com/en/articles/20001072-exporting-monthly-usage-details-from-the-api-usage-dashboard), [OpenAI organization Costs API](https://developers.openai.com/api/reference/resources/admin/subresources/organization/subresources/usage/methods/costs), [Anthropic spend reports](https://support.claude.com/en/articles/12883420-view-usage-analytics-for-team-and-enterprise-plans).


### 2026-11-07 — Explicit unmatched vs ambiguous invoice attribution

- [x] Added migration `0060_ai_invoice_match_classification.sql` with a versioned request-level reconciliation RPC that separately reports exact matched, unmatched (zero candidate runs), and ambiguous (multiple candidate runs) invoice line amounts and counts.
- [x] Preserved the total unallocated amount as the sum of unmatched and ambiguous lines; aggregate cost lines without request IDs remain unmatched/unallocated rather than being guessed onto runs.
- [x] Updated the owner/admin invoice API and governance UI to expose unmatched and ambiguous actual amounts and line counts separately.
- [x] Added regression coverage for the new migration, API RPC name and classification fields.
- Changed files: `supabase/migrations/0060_ai_invoice_match_classification.sql`, `src/app/api/v1/ai/governance/invoices/route.ts`, `src/components/settings/ai-governance-page.tsx`, `src/__tests__/46-ai-invoice-reconciliation.test.ts`.
- Commits: `14d2496`, `657b55f`, `3bb8812`, `b77b629`.
- Verification: tests authored but not executed; migration not applied to any hosted Supabase project. Real provider invoice exports are still required to validate source mappings and totals.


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
- Remaining Section 1 blockers: execute migration reset and SQL/runtime tests against disposable local infrastructure; validate exact CSV/JSON response variants against sanitized real OpenAI and Anthropic exports; reconcile provider export subtotals to actual invoices including separately billed Priority Tier commitments, credits, taxes and adjustments; validate negotiated/regional profile rates against actual contracts/invoices; verify third-party native billing and signed adjustments; identify and implement any additional provider/SKU dimensions required by real invoices. Trusted scope configuration is implemented through server-managed settings and encrypted per-credential metadata, with tenant/BYOK isolation; validate its configured values against actual provider accounts and contracts.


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


## Current validation gate — 2026-11-07

- Supabase migration versions are unique again: MCP migrations were renumbered to 0064–0066, and the local `test:db` command now rejects duplicate or malformed migration filenames before resetting the disposable local database.
- The SQL tests `supabase/tests/0063_ai_invoice_match_classification.sql` and `supabase/tests/0064_ai_organization_pricing_profiles.sql` are present and wired into `test:db`, but have not been executed in this environment because Bun, Supabase CLI, Docker and psql are unavailable.
- Runtime import, profile-selection and budget-settlement tests remain to be executed.
- OpenAI CSV/Costs API and both Anthropic JSON response variants still require sanitized real exports. Aggregate exports that lack request identifiers must remain unmatched/unallocated rather than being assigned to individual requests.
- Full invoice reconciliation still requires invoice documents/exports containing credits, taxes, fees and separately billed Priority Tier commitments. Anthropic Analytics Cost amounts are net of discounts but before credits; list_amount is metadata and must not be added to net actual cost.
- Negotiated/regional profile rates require actual contracts and invoice lines. Third-party native billing sources require real exports to validate their dimensions and adjustment treatment.
- Region, processing tier and rate type must come from trusted server-side request configuration whenever provider response metadata is absent. Do not infer these dimensions from model names or arbitrary URLs.
- No hosted Supabase project was connected or modified.

## Trusted provider scope — 2026-11-08

Pricing scope can now be configured without trusting browser-supplied dimensions:

- Server-managed provider keys use `LAYLAFLOW_AI_<PROVIDER>_PRICING_<REGION|TIER|RATE_TYPE>` environment variables. Legacy `LAYLAFLOW_AI_*` aliases remain supported; LaylaFlow-prefixed values take precedence.
- Tenant-owned provider API-key credentials can carry optional trustedPricingRegion, trustedPricingTier and trustedPricingRateType values, encrypted alongside the credential and editable by an owner/admin in Settings → Credentials.
- Workflow AI Agent, OpenAI completion, RAG and metered integration paths use the credential's own metadata; they do not inherit a global environment scope for tenant credentials. Agent Playground BYOK requests explicitly disable server environment fallback.
- Provider-reported and trusted dimensions must agree. Malformed or conflicting metadata prevents cost pricing; it is not silently overridden.
- Actual scope values still require validation against provider account settings and signed contracts. No provider exports or contracts have been supplied, so this is configuration support, not empirical price verification.

## Deterministic identity for aggregate native exports

OpenAI Cost CSV/Costs API, Anthropic Cost API and AWS Bedrock CUR records may not expose a stable line-item identifier. Their fallback `line_item_id` is now based on a SHA-256 fingerprint of canonical normalized billing dimensions. Rows with identical dimensions receive deterministic occurrence suffixes ordered by amount; the amount itself is excluded from the identity so the database's immutable-fact check rejects a revised charge instead of importing it as a second charge. Identity deliberately excludes row position and volatile report refresh metadata. A provider reordering rows or adding an unrelated line therefore does not turn previously imported facts into new invoice identities. Rows with a native stable line ID continue to use that provider ID. This improves duplicate-import idempotency; it does not create request IDs or make aggregate charges request-matchable.

### Report freshness metadata is not an invoice fact

Anthropic `data_refreshed_at` is checked by the import API as a report-freshness prerequisite. It is intentionally not persisted as an immutable invoice-line dimension: the same provider line may appear in multiple refreshed snapshots, and a refresh timestamp change must not turn an unchanged charge into a conflicting or duplicate invoice fact. The line's service-period and billing dimensions remain the durable facts.

### Native export time-bucket validation

For OpenAI Cost CSV and Anthropic Cost API imports, an omitted optional time boundary may use the caller-supplied service period (or the next UTC day when an OpenAI start-only daily row is supplied). A supplied but malformed timestamp is never treated as omitted: the whole import is rejected. Valid timestamps must remain within the declared service period. This prevents malformed provider dates from being silently reclassified into a wider invoice period.
