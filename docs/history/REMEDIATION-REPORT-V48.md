# FlowPilot AI — Feature Expansion v48

## Feature delivered: Native GitHub and Shopify webhook triggers

This increment expands the automation platform's real inbound event sources. It is not an audit-only change.

### End-to-end implementation
- **Webhook creation UI:** added GitHub and Shopify provider choices alongside generic HMAC and Stripe; each provider accepts its own signing secret and optional event allowlist.
- **Secret storage:** provider-supplied secrets are encrypted at rest and never echoed in API responses. Only generated generic FlowPilot secrets are shown once.
- **Signature verification:** GitHub `X-Hub-Signature-256` validates the `sha256=<hex>` HMAC; Shopify `X-Shopify-Hmac-Sha256` validates the base64 HMAC; existing Stripe timestamp tolerance and generic HMAC behavior remain intact.
- **Provider event filtering:** GitHub filters use `X-GitHub-Event`, Shopify filters use `X-Shopify-Topic`, and generic/Stripe filters use the payload's top-level `type`. Existing exact-match allowlist behavior is retained.
- **Secret rotation/update:** added an organization-scoped, owner/admin-only `PATCH /api/v1/webhooks/:id` operation for updating provider-managed secrets, with encryption and no secret echo. Generic HMAC endpoints continue to use the one-time rotate flow.
- **Database compatibility:** added `supabase/migrations/0050_github_shopify_webhook_signatures.sql` to allow `github` and `shopify` in the existing `signature_type` constraint. This migration has **not** been applied to any live database.
- **Regression coverage:** extended provider signature tests and production verifier invariants for native header formats, tamper rejection, event type resolution, provider persistence, encrypted secrets, and update endpoint wiring.

## Verification performed
- `node scripts/verify-production.mjs`: passed.
- `node scripts/generate-openapi.mjs --check`: passed (66 paths, 96 operations).
- Standalone Node smoke tests for generic HMAC, GitHub HMAC, Shopify HMAC, tampered payload rejection, and native event-header resolution: passed.
- TypeScript parser check on touched files reported no TS1xxx syntax diagnostics. Semantic diagnostics remain dominated by missing dependencies/type declarations because this workspace has no `node_modules`.
- Bun suite, full semantic TypeScript check, ESLint, Next production build, PostgreSQL migration tests, and live GitHub/Shopify/Stripe delivery tests were not run here.
- No live Supabase connection was used; migration 0050 remains pending deployment.

## Release status
This is a completed source-level feature increment, **not a production-readiness certification**. Before enabling provider types in a deployed environment, apply migration 0050 and pass dependency-aware CI, PostgreSQL migration tests, and provider delivery integration tests.
