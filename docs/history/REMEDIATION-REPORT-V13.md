# FlowPilot v13 Remediation Report

## Scope
Final release-hardening pass from v12.

## Fixed
- Corrected invalid PL/pgSQL in `0021_invitation_actor_authorization.sql` (`FOR SHARE` -> `FOR UPDATE`).
- Invitation signup now rejects a supplied `invited_org_id` when no matching pending invitation exists instead of silently creating an unrelated organization.
- Added explicit response projections for project and organization mutation APIs to prevent future-column leakage.
- Production verifier now guards the corrected invitation trigger syntax and invitation-failure behavior.

## Verification
- `node scripts/verify-production.mjs`: PASS
- Static source/security scans: PASS
- JavaScript/MJS syntax: PASS
- Shell syntax: PASS
- Archive integrity: PASS

## Environment-dependent gates
The repository must still execute its real Bun/CI and deployed infrastructure gates before live launch:
`bun install --frozen-lockfile`, `bun run lint`, `bun run typecheck`, `bun test`, `bun run build`, Supabase migrations/RLS, Redis/BullMQ, provider/OAuth, webhook, and deployed E2E.
