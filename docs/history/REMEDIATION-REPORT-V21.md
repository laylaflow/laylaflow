# FlowPilot AI v21 — remediation report

## Implemented in this pass

### AI governance usage history
- Extended the owner/admin `GET /api/v1/ai/governance` response with the latest 25 AI budget reservations from the active organization's current UTC day.
- The query is scoped by `org_id`, bounded at the UTC-day start, sorted newest-first, and limited to 25 rows.
- The response deliberately omits reservation/run IDs. It includes status, reserved tokens, actual tokens when finalized, and timestamps.
- Added a recent-usage table to the AI Governance settings page. It displays timestamps in the administrator's local time, reservation status, reserved tokens, and actual tokens when available.
- Corrected governance copy to acknowledge supported AI workflow nodes while continuing to state that the system is not a dollar-cost meter and some provider paths may remain uncovered.
- Added regression contract tests and production-verifier checks for tenant scope, date bounds, result cap, and UI rendering.

## Verification performed

- `node scripts/verify-production.mjs` — passed.
- `node scripts/generate-openapi.mjs --check` — passed; 64 paths and 91 operations.
- TypeScript/TSX syntax transpilation — 250 files, zero syntax diagnostics.
- ZIP integrity check — performed after packaging.

## Not verified

- Bun tests were not run because Bun is unavailable in the environment.
- Dependency-aware semantic typechecking and Next.js production build were not run; the project dependencies are not installed in this environment.
- No PostgreSQL/Supabase runtime, RLS, or concurrency tests were run.
- No live Supabase connection was made and no migration was applied.

## Remaining material gaps

- This adds a bounded recent-usage view, not a complete AI cost ledger. Provider/model attribution and USD cost estimation remain outstanding.
- Failed and ambiguous AI operations continue to consume their reservation conservatively for the current UTC day.
- Some provider paths may still not be covered by the shared budget enforcement.
- Static verification and syntax transpilation do not certify production readiness.
