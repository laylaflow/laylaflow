# LaylaFlow final engineering report

Written 2026-12-07 against `main`. Statuses follow the brief: PASS is implemented and verified, PARTIAL is implemented but not fully verified, FAIL is broken or incomplete, BLOCKED cannot be verified because something outside the code is missing. Nothing is marked PASS from a commit alone.

Two kinds of verification are kept apart. **Source** means code read, unit tests run in the workspace, static checks. **Deployed** means observed on the running service or production database. Only the database items below are Deployed.

## Go / no-go

**NO-GO for declaring the platform globally autonomous production-ready.** Gates not met: backup restoration demonstrated, worker and queue recovery demonstrated, integration actions verified against real providers, webhook and polling triggers verified, end-to-end scenarios A to H run, production builds proven by CI. The reasons are listed under Blockers. None of them is a known broken feature; they are things not yet proven.

## Workstreams

| # | Workstream | Status | Basis |
|---|---|---|---|
| 1 | Agent durable execution | PARTIAL | Source audit found recovery sweeps and resume logic in place. Only gap found was shutdown latency. No worker was killed in a live test. |
| 2 | Workflow reliability | PARTIAL | Source audit. Per-node retry policy, external write ledger (0238) and execution recovery exist with unit tests. Not exercised against a live worker and Redis. |
| 3 | Integration runtime | PARTIAL | Source audit. No connector has been run against its real provider, so none may be labelled operational. |
| 4 | Security and tenant isolation | PARTIAL | Table privileges revoked and verified on the production database (Deployed). Policies and API guards checked in source and by `scripts/check-route-guards.mjs`. No live two-organization attack test. Leaked-password protection is an owner action. |
| 5 | Approval governance | PARTIAL | Hash-bound proposals, single-claim execution, different executor, expiry, revocation, and now approver-still-authorized (0239). Verified in source and by tests. Live approve, modify, replay not run. |
| 6 | Knowledge and retrieval | PARTIAL | Duplicate refusal by content hash, replace with versioning, Word and Excel ingestion. PDF not supported. No live upload, search and delete run. |
| 7 | Infrastructure and recovery | BLOCKED | Disaster recovery plan written. Blueprint exists in `render.yaml` but is not applied, so the live service has no CI gate. Backups and PITR status unknown. No restore drill. |
| 8 | Observability | PARTIAL | Gauges for queue, stuck runs, AI cost, steps, integrations, credentials. Alert rules documented. Optional OTLP span export added. No alert target configured (`ERROR_WEBHOOK_URL` unset), no collector connected. |

## Acceptance scenarios

All eight are **not run**, status BLOCKED. They need a deployed worker, Redis, a second organization, provider test accounts and a throwaway Supabase project.

| Test | Status | What is missing |
|---|---|---|
| A Customer enquiry | BLOCKED | Real webhook source, provider send account |
| B Worker failure | BLOCKED | Ability to kill and replace the Render worker, then compare steps |
| C Isolation | BLOCKED | Two live organizations to attack through API and database. Privilege hardening is verified on the database, which is one part of it |
| D Integration failure | BLOCKED | Provider throttling and downtime to provoke |
| E Prompt injection | BLOCKED | Live agent run. Intake text is fenced and rate limited in source |
| F Knowledge | BLOCKED | Live upload, embedding, search, delete |
| G Approval integrity | BLOCKED | Live proposal. Claim function logic is tested in source |
| H Disaster recovery | BLOCKED | Backup access and a throwaway project |

## Files and migrations from this effort

Migrations added and applied to production by name: 0235 revoke excess table privileges, 0239 proposal approver still authorized, 0240 knowledge base content hash unique, 0241 operational metrics for AI, steps and integrations. Each file carries its rollback note. 0236 to 0238 came from other sessions. Production also has `0239_workflow_circuit_breaker`, which has no file in the repo.

Code and docs: `src/services/document-text-extraction.ts`, `src/services/knowledge-base-rules.ts`, `src/services/knowledge-base-ingestion.ts`, `src/lib/otlp-exporter.ts`, `src/services/operational-metrics.ts`, `src/lib/metrics.ts`, knowledge base and proposal execute routes, `src/lib/validations.ts`, `src/lib/store.ts`, the knowledge base settings page, `scripts/verify-production.mjs`, `docs/OBSERVABILITY.md`, `docs/DISASTER_RECOVERY.md`, `PRODUCTION.md`.

Tests added: 370 table privilege hardening, 371 approver still authorized, 372 knowledge duplicates and replacement, 373 usage metrics, 379 Office extraction, 380 Office upload wiring, 381 OTLP export.

## Security issues resolved

TRUNCATE, TRIGGER and REFERENCES were open to `anon` and `authenticated` on five tables (marketplace listings, node comments, governance policies, iterator items and runs). Revoked and confirmed on production. An approver demoted after approving could still have the action executed. Execution now requires the approver to still be an active owner or admin.

## Tests executed

New tests pass in the workspace. Many existing tests cannot load here because `next/server`, `zod` and `tslib` are not installed and installs are blocked, so they fail identically with and without these changes. No full type-check or full suite has run since the early security commit. `node scripts/verify-production.mjs` passes. Migration version check passes (219 files, unique prefixes).

## Build and deployment

GitHub Actions has not run for recent commits: every job was refused with a billing message ("recent account payments have failed or your spending limit needs to be increased"). So CI results do not exist for these commits. The hand-made Render service deploys every push without waiting for checks. The latest commit deployed to live status with no error-level log lines in the first minute. No real request was made against it from the workspace.

## Integration providers tested against real APIs

None.

## Worker recovery and backup restoration results

Neither has been run.

## Remaining limitations

- PDF files cannot be ingested (needs a parser library).
- Ingestion has no job tracking. Embeddings run one chunk at a time, pinned by cost tests 45, 46 and 127.
- Graceful shutdown of a worker can take longer than ideal.
- One database in one region.

## Production release blockers

1. Fix GitHub billing so CI runs, then confirm the full suite and build pass.
2. Apply the Render Blueprint with the same two encryption keys so deploys wait for checks, then remove the hand-made service.
3. Find out Supabase backup and PITR status, keep an offline copy of both encryption keys, and run the restore drill in `docs/DISASTER_RECOVERY.md`.
4. Run scenarios A to H on a deployed environment with test accounts and record results here.
5. Test each advertised connector against its real provider, or mark it unavailable.
6. Set an alert target (`ERROR_WEBHOOK_URL`) and enable leaked-password protection.
7. Commit the missing `0239_workflow_circuit_breaker` migration file.
8. Nigerian lawyer review of the legal pages, and the domain and `NEXT_PUBLIC_*` settings.
