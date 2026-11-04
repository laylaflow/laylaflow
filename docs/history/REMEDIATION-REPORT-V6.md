# FlowPilot v6 Deep Remediation Report

## Scope
This pass addresses the P0/P1 defects identified during the independent CTO audit of v5.

## Implemented
- Fixed request logger runtime crash by importing `node:crypto`.
- Removed the Caddy user-controlled localhost port proxy primitive.
- Added a 2 MiB Caddy request-body limit and bounded webhook body streaming.
- Corrected OAuth expiry handling to keep epoch milliseconds as numbers.
- Replaced the credential refresh endpoint's arbitrary stored token URL flow with the canonical provider registry.
- Added distributed database-backed credential refresh locks to prevent multi-worker token rotation races.
- Re-read credentials after acquiring the refresh lock before calling the provider.
- Added OAuth refresh to credential testing.
- Added atomic OAuth-state consumption with expiry enforcement.
- Added final live organization membership and project authorization checks during OAuth callback.
- Added integration/auth-type validation for credential creation.
- Prevented browser-created OAuth credentials; OAuth credentials now originate from the provider Connect flow.
- Added a real OAuth Connect action to the Credentials workspace.
- Revoked authenticated Supabase sessions during logout where a server-held refresh token is available.
- Added client-side single-flight refresh to prevent concurrent refresh-token races.
- Removed the unfinished PostgreSQL node/integration from the production catalog rather than shipping a node with a missing driver.
- Restored important ESLint correctness rules including `no-undef`, `no-redeclare`, `no-unreachable`, `prefer-const`, and unused-variable detection.
- Added migration `0008_credential_refresh_locks.sql`.
- Extended production static verification for the new migration, Caddy proxy hardening, logger dependency, and unsupported PostgreSQL node.
- Updated the websocket example so it no longer teaches the unsafe `XTransformPort` mechanism.

## Verification performed in this environment
- `node scripts/verify-production.mjs` — PASS
- Modified TypeScript/TSX transpilation diagnostics — PASS
- Production source scans for `XTransformPort` and unsupported PostgreSQL node — PASS
- ZIP/source integrity — pending final packaging

## Verification not falsely claimed
The execution environment does not contain the project's installed dependencies or Bun runtime. Therefore this report does **not** claim that `bun install --frozen-lockfile`, `bun run lint`, `bun run typecheck`, `bun test`, or `bun run build` passed locally. Those remain mandatory CI/deployment gates.
