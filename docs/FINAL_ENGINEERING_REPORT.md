# LaylaFlow final engineering report

Written 2026-12-07 against `main`. Statuses follow the brief: PASS is implemented and verified, PARTIAL is implemented but not fully verified, FAIL is broken or incomplete, BLOCKED cannot be verified because something outside the code is missing. Nothing is marked PASS from a commit alone.

Two kinds of verification are kept apart. **Source** means code read, unit tests run in the workspace, static checks. **Deployed** means observed on the running service or production database. Only the database items below are Deployed.

## Go / no-go

**NO-GO for declaring the platform globally autonomous production-ready.** Gates not met: backup restoration demonstrated, worker and queue recovery demonstrated, integration actions verified against real providers, webhook and polling triggers verified, end-to-end scenarios A to H run, production builds proven by CI. The reasons are listed under Blockers. None of them is a known broken feature; they are things not yet proven.

## Workstreams

| # | Workstream | Status | Basis |
|---|---|---|---|
| 1 | Agent durable execution | PARTIAL | Source audit found recovery sweeps and resume logic in place. The one gap found, slow hand-back of running work on a deploy, is fixed: the worker stops taking jobs, lets running executions finish, then releases the rest so another worker resumes them at once (test 382). No worker was killed in a live test. |
| 2 | Workflow reliability | PARTIAL | Source audit. Per-node retry policy, external write ledger (0238) and execution recovery exist with unit tests. Not exercised against a live worker and Redis. |
| 3 | Integration runtime | PARTIAL | Source audit. No connector has been run against its real provider, so none may be labelled operational. |
| 4 | Security and tenant isolation | PARTIAL | Table privileges revoked and verified on the production database (Deployed). Policies and API guards checked in source and by `scripts/check-route-guards.mjs`. No live two-organization attack test. Leaked-password protection is an owner action. |
| 5 | Approval governance | PARTIAL | Hash-bound proposals, single-claim execution, different executor, expiry, revocation, and now approver-still-authorized (0239). Verified in source and by tests. Live approve, modify, replay not run. |
| 6 | Knowledge and retrieval | PARTIAL | Duplicate refusal by content hash, replace with versioning, Word, Excel and PDF ingestion, embeddings sent in batches of 50, exact-word plus meaning search merged by rank fusion (migration 0243, live on production, service role only), PDFs up to 100 MB and 1,000 pages, scans included, read in the background by the worker page by page (English, French, Spanish, Portuguese and Arabic, up to three per file; resumable, cancellable, progress shown, unclear pages left out and listed; migration 0247; small PDFs sent through the old request path keep its 2 MB limit; verified with a real scanned fixture and unit tests, not yet with a real large scan on the deployed site or worker), and a history of every upload attempt with its failure reason (migration 0242, live on production). No live upload, search and delete run, and PDF reading has not been exercised on the deployed site. |
| 7 | Infrastructure and recovery | BLOCKED | Disaster recovery plan written. Blueprint exists in `render.yaml` but is not applied, so the live service has no CI gate. Backups and PITR status unknown. No restore drill. |
| 8 | Observability | PARTIAL | Gauges for queue, stuck runs, AI cost, steps, integrations, credentials. Alert rules documented. Optional OTLP span export added. No alert target configured (`ERROR_WEBHOOK_URL` unset), no collector connected. |

## Acceptance scenarios

All eight are **not run**, status BLOCKED. A runner (`scripts/acceptance-live.mjs`, covers C, F and the recovery check of B) and a step list for the rest (`docs/ACCEPTANCE_RUNBOOK.md`) are ready, so each can be recorded as PASS or FAIL once the accounts exist. They need a deployed worker, Redis, a second organization, provider test accounts and a throwaway Supabase project.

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

Migrations added and applied to production by name: 0235 revoke excess table privileges, 0239 proposal approver still authorized, 0240 knowledge base content hash unique, 0241 operational metrics for AI, steps and integrations, 0242 knowledge ingestion log. Each file carries its rollback note. 0236 to 0238 came from other sessions. Production also has `0239_workflow_circuit_breaker`, which has no file in the repo.

Code and docs: `src/services/document-text-extraction.ts`, `src/services/knowledge-base-rules.ts`, `src/services/knowledge-base-ingestion.ts`, `src/lib/otlp-exporter.ts`, `src/services/operational-metrics.ts`, `src/lib/metrics.ts`, knowledge base and proposal execute routes, `src/lib/validations.ts`, `src/lib/store.ts`, the knowledge base settings page, `scripts/verify-production.mjs`, `docs/OBSERVABILITY.md`, `docs/DISASTER_RECOVERY.md`, `PRODUCTION.md`.

Tests added: 370 table privilege hardening, 371 approver still authorized, 372 knowledge duplicates and replacement, 373 usage metrics, 379 Office extraction, 380 Office upload wiring, 381 OTLP export, 382 worker shutdown drain, 383 embedding batches, 384 upload history, 385 PDF ingestion.

## Security issues resolved

TRUNCATE, TRIGGER and REFERENCES were open to `anon` and `authenticated` on five tables (marketplace listings, node comments, governance policies, iterator items and runs). Revoked and confirmed on production. An approver demoted after approving could still have the action executed. Execution now requires the approver to still be an active owner or admin.

## Tests executed

Run on 2026-12-07 on commit e1139e62 in a clean dependency install (the same steps as the CI file, run by hand because CI itself cannot start, see below): `bun run typecheck` clean, `bun run lint` 0 errors (152 warnings), `bun run verifyProduction` pass, the focused scripts (`test:ai-pricing`, `test:ai-invoices`, `test:ai-money`, `test:request-body`, `test:safe-retries`, `test:monitor-health`, `evals:gate`) pass, and the full `bun test` suite passes: 7,653 tests across 623 files, 0 failures. `bun run build` is proven by Render's own build of the same code. Not run: the browser end to end tests and the disposable database migration test, which need a browser and Docker.

Running the full suite found and fixed three real problems that the per-file runs here had hidden: three of my test files leaked module mocks into later files (6 failures became 325), a test still expected one embedding request per chunk after batching, and a type error and two lint errors in a test from another session.

## Build and deployment

GitHub Actions has not run for recent commits: every job was refused with a billing message ("recent account payments have failed or your spending limit needs to be increased"). So CI results do not exist for these commits. The hand-made Render service deploys every push without waiting for checks. The latest commit deployed to live status with no error-level log lines in the first minute. No real request was made against it from the workspace.

## Integration providers tested against real APIs

None.

## Worker recovery and backup restoration results

Neither has been run.

## Remaining limitations

- Large scans are read at roughly a few seconds per page, so a 1,000 page scan takes hours; the worker needs about 1 GB of memory for the biggest files. Only PDFs use the background path; Word and Excel stay at 2 MB.
- Uploads are still processed inside the web request (now two provider calls at most for a maximum size document) rather than by a background queue. Each attempt is recorded, but a request killed mid-way is only marked failed the next time the history is read.
- One database in one region.

## Incident: main overwritten, 2026-12-07

Between 01:12 and 01:38 UTC the `main` branch was force-pushed over four times with an unrelated 15-file project, authored as `qwen.ai[bot]` but pushed with the repository owner's own credentials. Render tried to build it and every build failed, so the live service never served it. `main` was restored to its exact pre-incident commit (confirmed from GitHub's ref update log, which shows an unbroken chain of pushes) and the owner revoked the access. Recommended: branch protection on `main` that blocks force pushes (needs a paid plan for a private repo).

## Production release blockers

1. Fix GitHub billing so CI runs (every job still ends in 3 seconds with no steps run), then confirm the full suite and build pass. Until then the only build check is Render's own build, which does type-check.
2. Apply the Render Blueprint with the same two encryption keys so deploys wait for checks, then remove the hand-made service.
3. Find out Supabase backup and PITR status, keep an offline copy of both encryption keys, and run the restore drill in `docs/DISASTER_RECOVERY.md`.
4. Run scenarios A to H on a deployed environment with test accounts and record results here.
5. Test each advertised connector against its real provider, or mark it unavailable.
6. Set an alert target (`ERROR_WEBHOOK_URL`) and enable leaked-password protection.
7. Commit the missing `0239_workflow_circuit_breaker` migration file. Done 2026-12-12: `supabase/migrations/0248_workflow_circuit_breaker.sql`, verified against a rebuilt schema (see DISASTER_RECOVERY.md, Drill log).
8. Nigerian lawyer review of the legal pages, and the domain and `NEXT_PUBLIC_*` settings.

## Agent outcome feedback loop (Virtual Office AI Employees)

Each AI Employee has a scorecard built from facts: steps finished or failed, runs a reviewer approved, edited or rejected, and optional thumbs up or down on a result, with a four-week trend. A warning appears only with enough evidence (at least 5 decisions, 8 runs or 5 thumbs) and names the numbers; an owner or admin can then pause the agent with one click, and a paused agent's desk steps stop with a clear message until resumed. Nothing is paused automatically. Limits: only Virtual Office agents (not workflow AI nodes yet); fixed-pipeline runs without step records give no signal; thresholds (40% rejected, 25% failed, 50% thumbs down) are starting values that have not been tuned on real traffic; migration applied in production, not exercised with live reviews.
