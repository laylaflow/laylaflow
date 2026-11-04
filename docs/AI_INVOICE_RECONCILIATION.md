# AI provider invoice reconciliation

## What this feature proves

FlowPilot keeps **per-run standard-rate estimates** in `ai_budget_reservations` and **actual provider invoice line amounts** in `ai_provider_invoice_lines`. The dashboard compares them by provider and invoice billing period. It does not claim to know an exact per-run actual charge unless the provider supplies a request-level line that can be safely mapped; current invoice import does not allocate invoice totals back to individual runs.

The actual figure is the amount from the normalized invoice line, stored in integer USD micro-dollars. Negative amounts are allowed for provider credits/adjustments. Only USD is accepted so the application does not silently invent an exchange rate.

## Import procedure

1. Export the provider's billing/usage invoice for the period you want to reconcile.
2. Filter it to AI/API usage charges that should be compared to FlowPilot's AI ledger. Include applicable AI cache, batch/priority processing, negotiated pricing, third-party hosting markups, and credits when those amounts are present in the invoice export. Do not include unrelated cloud services or taxes unless your finance team deliberately treats them as part of AI spend.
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

Optional columns: `model`, `usage_type`, `quantity`, and `unit`. Do not place API keys, prompts, customer data, or credentials in any column.

Limits: 2 MB per upload and 5,000 lines per import. The database enforces the organization boundary and uniqueness again, and the import is one transaction.

## Interpreting reconciliation

- **Actual billed (USD)**: sum of imported invoice line amounts for a provider and billing period.
- **Estimated (USD)**: sum of priced per-run estimates recorded in that provider/period.
- **Variance (USD)**: actual billed minus estimated. Positive means the invoice exceeds the modeled estimates; negative means it is lower.
- **Unpriced runs**: runs in the period whose model/usage could not be priced. These are not assigned fabricated zero-cost values.

A variance is a reconciliation signal, not proof of an individual request's charge. Different provider metering boundaries, rounding, retries, discounts, credits, cloud hosting, and invoice adjustments can cause differences. Investigate the provider invoice before changing the pricing catalog.

## Operational prerequisite

Apply migrations through the normal reviewed migration process in a **disposable local Supabase/PostgreSQL environment first**. `supabase/config.toml` defines the local project; run `supabase start`, `supabase db reset`, then execute `supabase/tests/0043_ai_provider_invoice_reconciliation.sql` against the local database. The SQL test also verifies exact aggregation beyond PostgreSQL bigint range. Never point this test at a production database. This repository change has not been applied to a live database from this environment.

## Financial precision contract

All integer micro-dollar amounts returned by governance APIs are serialized as base-10 decimal strings. PostgreSQL `bigint` values must not be converted to JavaScript `Number` at API boundaries: aggregate invoice totals can exceed `Number.MAX_SAFE_INTEGER`, causing a silently incorrect variance. The UI formats and compares these values with `BigInt` and renders six fractional USD digits. Token counts and row counts remain ordinary numbers because they are bounded independently.

## Exact aggregate totals

Migration `0044_ai_invoice_numeric_aggregates.sql` sums money using PostgreSQL `numeric`, then returns aggregate money as decimal text (not a JSON number). Individual line items remain bounded integer micro-dollars, while sums across multiple imports can exceed the signed 64-bit range. The UI uses `BigInt`; monetary values must never pass through JavaScript `Number`. Migration `0045_ai_budget_money_text_rpc.sql` applies the same contract to the governance summary and recent per-run history.
