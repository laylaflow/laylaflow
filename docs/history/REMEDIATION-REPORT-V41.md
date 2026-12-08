# LaylaFlow AI — Remediation Report v41

## Durable operator reconciliation for ambiguous provider outcomes

### Implemented

- Added migration `0049_provider_action_reconciliation.sql` with a service-role-only transactional RPC and an organization-scoped, append-only reconciliation event table.
- Added `GET /api/v1/executions/:id/reconcile` for owner/admin users to inspect nodes whose provider outcome is ambiguous. It returns safe node metadata, error codes, and decision history without exposing node input, credentials, or provider response bodies.
- Added `POST /api/v1/executions/:id/reconcile` for owner/admin users to record `confirmed_succeeded`, `confirmed_not_performed`, or `still_unknown` decisions. Final decisions require a provider reference, are single-write per node, and are persisted transactionally.
- SQL checks enforce execution organization scope, failed execution state, node/execution relationship, and an ambiguous node error code. Direct table access is revoked from public/anon/authenticated roles; UPDATE/DELETE/TRUNCATE are blocked.
- Added disposable PostgreSQL integration test `supabase/tests/0049_provider_action_reconciliation.sql` for cross-organization rejection, final decision persistence, duplicate final-decision rejection, and no automatic resume.
- Added contract tests and production invariant checks.

### Safety boundaries

- Reconciliation is an explicit operator attestation, not automatic provider verification. The API does not claim to query Slack, Gmail, or arbitrary custom connectors on the operator's behalf.
- Reconciliation never resumes or replays an execution. The workflow engine still lacks a complete checkpoint-aware resume flow after a failed provider action. A new execution should only be started after checking all earlier side effects and downstream business state.
- This migration is source-only and has not been applied to live Supabase.

### Verification status

Passed source-level checks after this pass: production invariant verifier (including the new reconciliation API/UI checks), generated OpenAPI inventory check (66 paths / 95 operations), safe retry runtime checks (4 scenarios), AI pricing/cache (25/25), invoice CSV, exact-money (13 assertions), request-body boundaries (4 cases), and TypeScript syntax parsing (275 TS/TSX files, zero parse errors). Full Bun tests, semantic TypeScript, ESLint, Next.js build, and actual PostgreSQL integration tests remain required. The disposable SQL test is added but has not been run because PostgreSQL tooling/runtime is unavailable in this environment.

**Status: not certified production-ready.**
