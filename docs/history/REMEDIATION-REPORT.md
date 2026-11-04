# FlowPilot Production Remediation — v4

## Implemented

- Upgraded Next.js runtime to 16.3.3 and aligned the Bun lockfile's Next/SWC runtime entries with the patched release.
- Fixed the registration API/UI contract mismatch by removing the server-only `name` requirement that the UI did not submit.
- Added email-confirmation-aware registration handling so the UI never enters the authenticated workspace without a real session.
- Removed production placeholder project/workflow identifiers (`proj-1`, `wf-1`).
- Added real project CRUD API endpoints with organization authorization, validation, persistence, and audit logging through the shared API handler.
- Added real project creation/update/delete store operations and a real Projects empty state/create workspace.
- Added real workflow creation from the dashboard/header/project workspace.
- Added persisted workflow-name editing in Canvas.
- Replaced static version-history entries with persisted workflow-version data.
- Replaced fake execution/integration sidebar badges with live data.
- Replaced fake notification entries with live execution activity.
- Replaced the credential test call to the OAuth refresh endpoint with the actual credential-test endpoint.
- Fixed credential add/delete/test UI handlers so success notifications only appear after successful backend operations.
- Fixed knowledge-base delete success handling.
- Corrected internal database/service failure responses from HTTP 400 to HTTP 500 in affected API routes.
- Strengthened production static verification to reject vulnerable Next.js resolution and production placeholder IDs.
- Added a production E2E HTTP smoke test covering login, project discovery, workflow create/read/update/version/delete.
- Added the production verification gate and optional E2E smoke test to CI.
- Added registration contract regression tests.

## Verification performed in this environment

- Production static verification: PASS.
- CI YAML parse: PASS.
- JavaScript syntax checks for production verification/E2E scripts: PASS.
- Targeted TypeScript diagnostics showed no new source-level type errors in the modified files; full typecheck could not resolve project dependencies because Bun/node_modules are not installed in the audit container.

## Required CI verification

The repository CI must execute:

1. `bun install --frozen-lockfile`
2. `bun run verifyProduction`
3. `bun run lint`
4. `bun run typecheck`
5. `bun test`
6. `bun run build`
7. optional production E2E smoke when E2E secrets are configured
