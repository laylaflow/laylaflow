# FlowPilot AI — v17 implementation report

## Implemented in this pass: scoped service API tokens

### Backend
- Added migration `0038_scoped_service_api_tokens.sql`.
- Added service-token storage to the database table map.
- Implemented cryptographically random `fp_live_` tokens and SHA-256 digest-only persistence.
- Added owner/admin-only list/create and revoke endpoints.
- Added expiry checks, live active organization-membership checks, last-used updates, and revoked-token rejection.
- Added explicit resource and HTTP-method scope enforcement in the shared API handler. Unknown routes are denied by default for service tokens.
- Added separate read/write scopes for projects, workflows, executions, schedules, approvals, integrations, credentials, contacts, conversations, knowledge base, webhooks, and templates; stats are read-only.
- Added API-token routes to generated OpenAPI inventory.

### UI
- Added an API Tokens page to the main application navigation.
- Added scope checkboxes, expiry selection, one-time token reveal/copy, active/expired/revoked state, last-used display, and revocation confirmation.
- Restricted navigation and UI management to organization owners/admins.

### Regression coverage
- Added `src/__tests__/42-api-token-scopes.test.ts`.
- Extended `scripts/verify-production.mjs` with storage, authorization, scope, UI wiring, and regression-test invariants.

## Verification results

| Check | Result |
|---|---|
| Production static verifier | Passed |
| Generated OpenAPI inventory | Passed — 63 paths, 89 operations |
| TypeScript/TSX syntax transpilation | Passed — 246 files, zero syntax errors |
| Direct runtime scope assertions | Passed — 6 assertions |
| Full semantic TypeScript typecheck | Not verified; project dependencies and Node type declarations are unavailable |
| Bun regression suite | Not run; Bun unavailable |
| Next.js production build | Not run; dependencies unavailable |
| PostgreSQL migration execution | Not run |
| Live Supabase/provider tests | Not run; no live database connection was made |

## Important limitations

- Migration `0038` must be reviewed and applied through the user's normal migration process before deployment; it has not been applied to live Supabase.
- The current scope map is intentionally allowlist-based. Routes not represented in the map cannot be accessed with service tokens until explicitly reviewed and mapped.
- Scope granularity is resource-level, not project-level. Tokens are organization-bound and inherit the creator's current organization membership role. A future pass should add project/resource restrictions if required by the product's threat model.
- End-to-end runtime validation still requires a disposable local Supabase/PostgreSQL environment and dependency installation.
- This is one implemented audit slice, not completion of every open P1/P2 finding in the CTO audit.

## Next implementation targets

1. Runtime integration tests for API token creation, expiry, revocation, organization membership removal, and scope enforcement.
2. Complete typed request/response/error contracts and developer API docs.
3. Durable AI usage/cost budgets and admin governance UI.
4. Trigger runtime coverage beyond the existing Stripe webhook slice.
5. Workflow dry-run, replay, test fixtures, and version comparison UI/backend.
6. Tenant-safe internal tables/data store, billing/entitlements, and incident-ready observability.
