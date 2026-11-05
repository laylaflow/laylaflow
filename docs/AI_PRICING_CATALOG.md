# FlowPilot AI pricing catalog

- **Catalog version:** `flowpilot-usd-standard-2026-10-29-v2`
- **Reviewed:** 2026-10-29
- **Implementation:** `src/services/ai-pricing.ts`
- **Persistence:** integer micro-USD in `ai_budget_reservations.estimated_cost_microusd`; catalog version stored per reservation.

## Standard public list rates

Rates below are USD per 1,000,000 tokens, for standard first-party API inference. The calculator uses exact model IDs/aliases only and refuses to guess for an unlisted model.

| Provider | Model ID | Input | Output | Notes |
|---|---|---:|---:|---|
| OpenAI | `gpt-6-luna` | $0.10 | $0.50 | Inputs over 272,000 tokens use $0.20 input / $0.75 output rates. |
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
| Anthropic | `claude-sonnet-5-5` | $2.00 | $10.00 | Current Sonnet model. |
| Anthropic | `claude-haiku-5-5` | $0.10 | $0.50 | Prompts over 100,000 tokens use $0.50 input / $2.50 output rates. |
| Anthropic | `claude-sonnet-5` | $2.00 | $10.00 | Previous Sonnet model. |
| Anthropic | `claude-sonnet-4-6` | $3.00 | $15.00 | Legacy but currently active model. |
| Anthropic | `claude-opus-5-5` | $4.00 | $20.00 | Cataloged for custom model selection. |
| Anthropic | `claude-sonnet-4-20250514` | $3.00 | $15.00 | Historical model ID retained for ledger interpretation; retired on the Claude API. |
| Anthropic | `claude-sonnet-4-5` | $3.00 | $15.00 | Historical alias retained for existing ledger rows; model is deprecated. |
| Anthropic | `claude-sonnet-4-5-20250929` | $3.00 | $15.00 | Historical snapshot retained for ledger interpretation. |
| Anthropic | `claude-haiku-4-5` | $1.00 | $5.00 | Standard listed rate. |
| Anthropic | `claude-haiku-4-5-20251001` | $1.00 | $5.00 | Pinned snapshot. |
| Anthropic | `claude-opus-4-5` | $5.00 | $25.00 | Historical/current legacy model rate. |
| Anthropic | `claude-opus-4-5-20251101` | $5.00 | $25.00 | Pinned snapshot. |

## Sources

- OpenAI model pricing and model lifecycle: <https://developers.openai.com/api/docs/pricing>, <https://developers.openai.com/api/docs/models>, <https://developers.openai.com/api/docs/deprecations>
- Anthropic model pricing and lifecycle: <https://platform.claude.com/docs/en/about-claude/pricing>, <https://platform.claude.com/docs/en/about-claude/model-deprecations>, <https://platform.claude.com/docs/en/about-claude/models/model-ids-and-versions>

## What the estimate does and does not mean

- Provider-reported input/output token counts are required for a priced run. If usage is absent or incomplete, the run is marked `usage_incomplete`; the token budget still charges the full reservation when provider usage is absent.
- A model absent from the exact-ID catalog is marked `unpriced_model`, not assigned a similar model's price.
- RAG embedding token usage is tracked separately from generation input/output and priced using its own embedding model.
- Estimates exclude cached-input/cache-write discounts, batch/flex/fast processing tiers, regional/data-residency uplifts, negotiated discounts, provider-side tool fees, taxes, and cloud-provider markups. They are **not provider invoices**.
- For custom provider gateways, local models, or other vendors without an exact rate card, monetary cost remains unpriced while applicable organization token reservations still apply.

## Maintenance procedure

1. Check the provider's official pricing and model-deprecation pages before each release that changes model options or provider integrations.
2. Add or change exact model IDs and rates in `src/services/ai-pricing.ts`; update the catalog version and review date.
3. Add runtime assertions to `src/__tests__/45-ai-cost-accounting.test.ts` and update this document in the same change.
4. Keep historical model rates only for interpreting existing reservations. Do not route new requests to retired models.
5. Run the full unit suite, semantic typecheck, production build, and PostgreSQL migration/integration tests before release.


## Prompt-cache accounting (catalog v2 extension)

The ledger records OpenAI cached input tokens and Anthropic cache-read, 5-minute cache-write, and 1-hour cache-write tokens when provider usage payloads expose them. Rates are applied only where this catalog has explicit rates. If a provider reports cache usage for a model whose cache rate is not explicitly cataloged, the run is marked `usage_incomplete` rather than charging the uncached rate as though it were exact. Anthropic aggregate cache-write usage without a lifetime breakdown is also not priced. The estimate remains standard-rate, not invoice reconciliation.
## Monetary calculation precision

The runtime converts catalog decimal rates into exact base-10 integer ratios and performs token-rate multiplication and summation with BigInt. It rounds the combined result upward once to the nearest micro-USD. It does not use binary floating-point arithmetic for monetary totals. Catalog entries must use ordinary decimal literals (for example, `0.3`, not a binary-float expansion such as `0.30000000000000004`). Values beyond JavaScript's safe integer range remain explicitly `usage_incomplete` rather than being serialized as an imprecise amount.
