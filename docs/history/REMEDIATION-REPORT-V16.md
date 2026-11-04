# FlowPilot AI — implementation pass v16

## Objective

Implement a concrete audit finding rather than adding source-only assertions: the prior `/api/v1/docs` OpenAPI document manually listed only a subset of implemented endpoints and could drift silently as routes changed.

## Implemented

- Added `scripts/generate-openapi.mjs`, which inventories actual Next.js `route.ts` handlers, derives their HTTP methods and path parameters, and produces a committed OpenAPI 3.0.3 document.
- Added `src/app/api/v1/docs/openapi.generated.json`, now covering **61 paths and 86 HTTP operations** in the checked-out source tree, including AI agent proposal execution, approvals, schedules, custom connectors, OAuth, conversations, and provider webhook ingress.
- Replaced the hand-maintained API spec in `src/app/api/v1/docs/route.ts` with the generated document.
- Added `openapi:generate` and `openapi:check` package scripts.
- Extended `scripts/verify-production.mjs` to fail when the generated spec is stale, unexpectedly small, or missing the approval and approved-agent-execution endpoints.
- Classified health, auth, OAuth callback, and public webhook ingress routes as unauthenticated in the generated operation inventory; other operations default to bearer authentication.

## Verification completed

- `node scripts/generate-openapi.mjs`: passed; 61 paths / 86 operations generated.
- `node scripts/generate-openapi.mjs --check`: passed; generated file is current.
- `node scripts/verify-production.mjs`: passed, including existing production invariants and the new API inventory checks.

## Known limitations — not falsely marked complete

- Request bodies and successful response payloads are generic where the route does not yet declare an OpenAPI schema. The document is now route-complete as an inventory, but it is **not yet a fully typed SDK-grade contract**.
- HTTP status descriptions are shared defaults; route-specific error codes, pagination schemas, idempotency headers, webhook signature details, and rate-limit headers still need explicit contracts.
- Bun tests, semantic TypeScript typecheck, Next.js production build, PostgreSQL migration tests, and provider integration tests were not run in this environment because Bun and project dependencies are unavailable here.
- No live Supabase connection was made and no migration was applied to live Supabase.

## Remaining CTO audit backlog

This pass closes only the incomplete API route inventory finding. The following still require implementation and runtime verification, not more claims of completion:

### Critical / high priority
1. Disposable PostgreSQL migration tests, RLS/tenant-isolation tests, worker/queue crash injection, provider contract tests, and green dependency-aware CI/build gates.
2. Durable external side-effect semantics: operation-level idempotency capability declarations, persisted provider request identifiers where available, ambiguity reconciliation, and explicit non-retryable unknown states.
3. Provider trigger lifecycle beyond Stripe inbound webhooks: polling cursors, subscription renewal, trigger test events, and provider-specific dedupe/rate-limit behavior.
4. Complete typed OpenAPI schemas, scoped API/service-account tokens with rotation/audit, and developer documentation.
5. Durable AI budgets/cost accounting, workspace quotas, prompt/version and evaluation controls, and adversarial RAG/tool tests.
6. Organization policy UI, audit log viewer/export, environment promotion/diff, and retention/data deletion controls.

### Medium / lower priority
7. OpenTelemetry tracing/metrics, queue-lag and provider-failure dashboards/alerts, SLOs, and dead-letter operations.
8. Workflow test-run fixtures, node dry-run/write suppression, input replay, and version diff/promotion.
9. Tenant-safe internal tables/state primitives with typed columns, revisions, query limits, and permissions.
10. Plan entitlements, durable usage metering, quota enforcement, billing lifecycle, and commercial operations.
11. Verified connector support matrix, connector contract-test kit/SDK, and a focused set of end-to-end golden workflows.

These items remain open until actual implementation and the relevant tests pass. No placeholder files or source-string checks are counted as functional completion.
