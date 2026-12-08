# LaylaFlow AI — Remediation Report v40

## Integration action identity and ambiguous outcomes

This pass builds on v39 and addresses concrete duplicate-side-effect risks in supported integration executors.

### Implemented

- Added shared deterministic action identity helpers derived from execution ID, stable workflow node ID, and provider/operation identity. Ephemeral node-execution row IDs are not part of the key.
- Generic HTTP write requests retain stable `Idempotency-Key` values.
- Slack `chat.postMessage` now receives a deterministic UUID `client_msg_id`, using Slack's message-deduplication field when execution/node identity is available.
- Gmail send adds a stable RFC `Message-ID` to support Sent-mail reconciliation. This is explicitly not treated as a Gmail idempotency guarantee.
- Custom connector write operations (`POST`, `PUT`, `PATCH`) receive a stable `Idempotency-Key`; provider support is not assumed.
- Slack/Gmail/custom-connector writes return `PROVIDER_OUTCOME_UNKNOWN` with `retryable: false` when transport/server failures make the external outcome ambiguous.
- Gmail server errors (5xx) are no longer automatically retryable for sends. Custom connector write 5xx responses are treated as ambiguous; read-only failures retain ordinary retry behavior where safe.
- Full-workflow retry endpoint now treats `PROVIDER_OUTCOME_UNKNOWN` as unsafe and returns the existing 409 duplicate-side-effect guard instead of replaying from the workflow start.
- Added regression contract assertions for stable provider identity, Slack message deduplication, Gmail reconciliation identity, and retry blocking.

### Important limits

- A provider-specific key only deduplicates when the provider honors it. Slack's `client_msg_id` is used for message deduplication; custom connector targets may ignore `Idempotency-Key`.
- Gmail's stable `Message-ID` is a reconciliation aid, not a guaranteed send idempotency mechanism. Operators must inspect the provider before deciding whether to retry an ambiguous send.
- This pass fails closed and exposes a clear outcome code, but does not yet implement a provider-aware, one-click reconciliation workflow for every connector. Such a workflow needs provider-specific query permissions and durable reconciliation state.
- Actual PostgreSQL crash-recovery/concurrent-worker tests and full CI still need to run in an environment with dependencies and PostgreSQL available. No live Supabase migration was applied.

## Verification

Expected to run in this environment: production invariant verifier, OpenAPI inventory check, safe retry runtime checks, AI pricing/cache, invoice CSV, exact-money, request-body checks, TypeScript syntax parse, and archive integrity.

Still release blockers unless run successfully in CI: Bun test suite (including new contract tests), dependency-aware TypeScript typecheck, ESLint, Next.js production build, PostgreSQL migration tests, crash-recovery and concurrent lease tests, and real provider integration tests for each enabled connector.

**Status: not certified production-ready.**
