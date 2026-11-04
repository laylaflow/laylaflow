# FlowPilot AI — Remediation Report v47

## Scope
Fixed a validation-severity bug: the DAG validator's `allowIncompleteConfig` option is intended for AI-generated drafts, but previously converted plaintext HTTP authentication headers into warnings. This could allow a draft validation result to appear valid despite embedding credentials in workflow configuration.

## Changes
- `src/services/dag-validator.ts`: plaintext authentication headers in generic HTTP request nodes now remain fatal validation errors, regardless of draft mode.
- `src/__tests__/29-manual-trigger-dag.test.ts`: added a regression test asserting draft mode cannot downgrade sensitive-header violations.
- `scripts/verify-production.mjs`: added invariant checks for the security rule and regression test presence.

## Verification
- `node scripts/verify-production.mjs`: passed, including the new security-critical draft validation invariant.
- `node scripts/generate-openapi.mjs --check`: passed (66 paths, 95 operations).
- Safe workflow retry runtime checks: passed (4 scenarios).
- AI pricing/cache runtime checks: passed (25/25).
- AI invoice CSV checks: passed.
- AI exact-money checks: passed (13 assertions).
- Bounded request-body checks: passed (4 cases).
- ZIP archive integrity: passed.
- Bun tests, semantic TypeScript checking, ESLint, production build, PostgreSQL tests, and live provider integration tests are not claimed as passing. The syntax scan helper was unavailable in this environment.
- No live Supabase connection or migration was used.

## Release status
Not production-ready until the full toolchain and integration gates pass.
