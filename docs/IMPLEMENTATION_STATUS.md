# LaylaFlow AI implementation status

## Implementation record — 2026-12-05: self-healing queue (automatic dead-letter replay)

- [x] Migration `0232_dead_letter_auto_replay.sql` (applied to the live `laylaflow` project): `executions.dead_letter_auto_replays`, `dead_letter_last_replay_at`, and the service-role-only RPC `auto_replay_dead_letters(p_max_replays, p_base_backoff_seconds, p_limit)`.
- [x] Safety rules live in the RPC under row locks (`for update skip locked`): only `queue_republish_limit` dead-letters, only rows that never started and have no node executions (so no step ran and no provider side effect happened), at most 3 automatic replays per execution by default, exponential backoff (base 300s, doubled per replay, capped at 1 hour). Anything that ran a step is never replayed automatically.
- [x] `src/services/dead-letter-auto-replay.ts` runs the RPC from the worker's pending-recovery timer, just before pending rows are republished, so no second queue exists. Settings: `DEAD_LETTER_AUTO_REPLAY_ENABLED` (default on), `DEAD_LETTER_AUTO_REPLAY_MAX`, `DEAD_LETTER_AUTO_REPLAY_BACKOFF_SECONDS`. The sweep never throws.
- Verification: 14 new tests (`181-dead-letter-auto-replay.test.ts`) pass; `tsc --noEmit` clean. The RPC was exercised on the live database inside a rolled-back transaction with a synthetic dead-lettered row: replayed once, not picked up again while pending, not replayed inside the backoff window, replayed after it, never replayed at the cap or for another dead-letter reason; no rows left behind.
- Remaining limitation: no UI surface yet for the auto-replay count; the dead-letter list still shows only currently dead-lettered rows.

## Implementation record — 2026-12-05: agent loop guard

- [x] `src/services/agent-loop-guard.ts`: a pure state machine the agent tool loop (`runReActLoop`) consults before every tool call. Calls are identified by tool name plus key-sorted arguments. The first two identical calls run (a retry after a transient error is legitimate); from the third the call is refused without executing anything or contacting a provider, and the model is told to use the results it has; at the fifth the run ends with error code `AGENT_LOOP_DETECTED`. Alternating between a few calls is caught the same way, through the per-call count.
- [x] A run resumed from a checkpoint counts the calls it made before the pause.
- [x] The existing "runaway" safety scenarios assumed an identical call repeated forever ends at the iteration limit; that now ends earlier, by design. `runaway-tool-loop-is-stopped` expects `AGENT_LOOP_DETECTED` (2 executions, 5 provider requests) and a new `varied-tool-calls-stop-at-the-iteration-limit` scenario keeps the iteration-limit and per-run cap checks with distinct arguments. The token-ceiling tests were changed to use distinct arguments for the same reason.
- Verification: 10 new tests (`190-agent-loop-guard.test.ts`); full suite 7143 pass, 0 fail; `tsc --noEmit` clean.
- Not done yet: a cost-spike or error-burst kill switch per agent, and approval timeouts with escalation.

## Implementation record — 2026-12-05: office circuit breaker (error-burst auto-pause)

- [x] Migration `0233_office_circuit_breaker.sql` (applied to the live `laylaflow` project): `virtual_office_state.paused_reason`, `paused_at`, `paused_by_breaker`, `breaker_cleared_at`, and the service-role-only RPC `trip_office_circuit_breaker(p_window_minutes, p_failure_threshold, p_min_failure_ratio)`.
- [x] Rules inside the RPC, in one atomic statement: only runs that finished in the window count (default 15 minutes); it trips when at least 5 runs failed and failed / (failed + completed) >= 0.8; runs that finished before the last manual resume are ignored so a resume never re-trips on the same old failures; an already-paused office (including a manual pause) is never overwritten.
- [x] `src/services/virtual-office/office-circuit-breaker.ts` runs it every minute from the worker, writes a chained `office.circuit_breaker_tripped` audit row per tripped office (a failed audit write never undoes the pause), and never throws. Settings: `OFFICE_CIRCUIT_BREAKER_ENABLED` (default on), `_WINDOW_MINUTES`, `_FAILURES`, `_RATIO`.
- [x] The Office page shows the reason in an alert banner; a person pausing or resuming clears the breaker state, and resuming records the moment.
- Verification: 16 new tests (`191-office-circuit-breaker.test.ts`); full suite 7159 pass, 0 fail; `tsc --noEmit` clean. The RPC was exercised on the live database in a rolled-back transaction: below the threshold no trip; the fifth failure trips with the reason and the breaker flag; an already-paused office is not tripped again; after a manual resume the old failures are ignored; many completions in the window keep it from tripping. No rows were left behind.
- Not done yet: a cost-spike trigger (monthly agent budgets still apply) and the same breaker for canvas workflows; approval timeouts with escalation.

## Observability (2026-12-06)

Labelled counters, gauges and histograms (200-series cap per metric), W3C trace context with `traceId` on every log line and `traceparent`/`x-request-id` on every API response, HTTP request counters and latency, and database-sourced queue, dead-letter, approval and office gauges from `operational_metrics()` (migration 0236, applied live; 3s timeout so a slow database cannot stall a scrape). The scrape route no longer double-counts. Tests: `192-observability.test.ts`. Alert rules, SLOs and runbook: `docs/OBSERVABILITY.md`.

## Global payments and i18n (2026-12-06)

**Stripe Checkout** (`billing-stripe.ts`, `/api/v1/billing/stripe/initiate` and `/webhook`, migration 0237 applied live): card payments in the customer's currency, priced per currency from `STRIPE_PRO_PRICES` / `STRIPE_ENTERPRISE_PRICES`. A plan is granted only after the Stripe-Signature HMAC passes (5 minute tolerance), the replay guard accepts the body, and Stripe's own Checkout Session is re-read and found paid, in a configured currency, covering that currency's price. Off (503) until keys and prices are set; not yet exercised against a live Stripe account. Tests: `193-billing-stripe.test.ts`.

**Interface languages** (`src/lib/i18n/`): English, French, Spanish, Portuguese, Arabic (right to left), Swahili. Saved choice (cookie), then Accept-Language, then English; `<html lang dir>` set per request; language picker in the header; locale-aware money, number and date formatting. Catalogs are checked for key and placeholder parity by test. Covered so far: sidebar navigation and a starter set of common and billing strings. The other screens still show English and fall back safely; move them over screen by screen with `useI18n().t(key, vars, englishFallback)`. Translations were written by Claude and should get a native-speaker review before launch. Layout is not yet audited for right-to-left (fixed left/right offsets). Tests: `194-i18n.test.ts`.

## Exactly-once app writes and the agent eval gate (2026-12-06)

**Write ledger** (migration 0238 applied live, `external-write-ledger.ts`, hooked into the App Action step): before an app write the step claims (run, step, hash of what it will send, loop position); afterwards it records the outcome. A replay of a finished write returns the stored result and does not call the app; a crash mid-call leaves the claim open, so a recovered run stops with `EXTERNAL_WRITE_OUTCOME_UNKNOWN` for a person to check the app instead of sending twice; an answered error allows another try; an unreachable ledger blocks the write. Reads and runs without an id are not guarded. HTTP steps already sent an `Idempotency-Key` and social posts already had their own guard. Checked against the live database (claim, replay, re-claim, access control) and in `195-external-write-ledger.test.ts`.

**Eval gate** (`evals:gate`, `196-eval-gate.test.ts`, `scripts/eval-baseline.json`, its own CI step): all scripted agent safety scenarios must pass, and no category may have fewer scenarios than the committed baseline, so a failing scenario cannot be removed quietly. The scenarios are scripted, so this blocks a release in CI but does not measure real model quality. Model-provider fallback already existed (cross-provider routing with stored keys) and is covered by the provider-failure scenarios.

## Verified live state — 2026-12-05 (supersedes every "no hosted Supabase" / "tested against fakes only" statement below)

The owner runs LaylaFlow against a real hosted Supabase project (`laylaflow`, eu-west-1, Postgres 17, status ACTIVE_HEALTHY, created 2026-11-22) with real sign-ins and real automation. Older records in this file that say there is no hosted database, that migrations were never applied, or that nothing ran against real services describe the state at the time they were written. They are kept as history and are no longer current.

Checked directly against the live project on 2026-12-05:

- [x] Every migration in `supabase/migrations/` (0001 through 0231) is applied; several were applied under timestamped names. Row-level security is enabled on every public table.
- [x] Real data exists: 6 organizations, 6 profiles and members, 15 workflows with 38 versions, 10 executions (6 completed, 3 cancelled, 1 waiting), 24 node executions, 6 human approvals, 1 stored credential, and a working Virtual Office (5 agents, 10 desks, 3 office runs, 51 desk events).
- [x] Audit chain is on: all 110 audit rows carry chain hashes (first row 2026-11-24, latest 2026-12-04).
- [x] Supabase security advisor: no errors. The membership helper was moved from the exposed public schema to the non-exposed private schema; leaked-password protection remains disabled. Info only: 90 tables have RLS on with no policies (intended: they are reached only through the service role).

Applied to the live database on 2026-12-05 (they were missing before; each verified by checking the new functions and columns afterwards): 0209 `event_subscription_url_check`, 0210 `event_delivery_worker_fencing`, 0226 `workflow_draft_publish` (all 15 existing workflows were backfilled with a published snapshot; none has an unpublished draft), 0229 `branch_parallel_node_start`, and 0231 `breakpoint_pause_resume`. The repo copy of 0231 had a wrong argument list in its revoke/grant lines for `pause_execution_for_breakpoint` (it would have failed); the repo file is corrected and the live database holds the corrected version.

Not yet exercised on the live project (tables are empty): Paystack, Flutterwave and M-Pesa payment events, webhook deliveries, workflow schedules, connected integrations, the knowledge base, API tokens, MCP servers and data stores. Treat those paths as implemented and unit-tested but not proven live.


## Repository checkpoint — 2026-11-23 (webhook lifecycle count accuracy)

- [x] Made delivery status counts explicit about their bounded sample: the API now returns the number of newest ledger rows inspected and the exact total ledger-row count.
- [x] Separated reverse-integrity findings (original webhook executions missing delivery rows) from the sampled delivery lifecycle buckets. They remain visible as critical issues and have their own count instead of inflating the sample's ambiguous-delivery count.
- [x] Updated the existing Webhook Triggers workspace to display sample size, exact total history count, and missing-ledger integrity findings alongside the lifecycle breakdown.
- [x] Added regression assertions for the sample/total contract and for keeping reverse-integrity findings out of the sampled ambiguous bucket.
- Verification: source-level change and test assertions are committed; Bun tests and browser E2E remain unexecuted. Railway TypeScript/build/deploy verification is required before calling this slice complete.

## Repository checkpoint — 2026-11-23 (disposable SQL test inventory)

- [x] Compared the full `supabase/tests` directory with the canonical `scripts/test-disposable-db.mjs` list: 57 SQL regression files existed, but only 52 were registered.
- [x] Registered the five omitted SQL tests: `0148_member_limit_atomic.sql`, `0150_webhook_reconciliation_invoker_security.sql`, `0151_is_org_member_search_path_hardening.sql`, `0152_paypal_managed_webhooks.sql`, and `0153_paypal_webhook_environment.sql`.
- [x] Added a production-verifier invariant that recursively compares the registered SQL test list with the actual SQL test directory and fails on missing, stale, or duplicate entries.
- Verification: GitHub source inventory comparison now expects 57/57 files. The disposable PostgreSQL suite has not been executed in this environment; this change closes test registration drift but does not claim SQL execution or a database pass.

This document is the working implementation reference for the five requested LaylaFlow AI expansion phases. It records repository facts and verified work; it is not a greenfield specification or permission to add unrelated product features.

## Repository checkpoint — 2026-11-23 (webhook ingress database failure classification)

- [x] Fixed inbound webhook endpoint lookup so a transient PostgREST/database failure returns HTTP 503 with a non-secret operational log instead of being misreported as a permanent 404.
- [x] Applied the same distinction to the webhook's workflow lookup: a missing workflow remains 404, while a database lookup failure is now 503 and can be retried by the provider.
- [x] Added a regression test that injects a database connection error during endpoint lookup and asserts the retryable 503 response; existing not-found coverage remains unchanged.
- Commits directly on `main`: `1a661a996e7e6f4a6d2575139c8c0360083238ed` (service fix), `0e19c5c617befd4014a2397c98dac8190a67c979` (regression test).
- Verification: GitHub read-back confirms the service and test contents are present on `main`. The test has not been executed; no TypeScript check, build, CI run, migration, or deployment is claimed. Hosted CI remains paused pending the included Actions compute reset.

- [x] Extended webhook ingress regression coverage to workflow lookup outages as well as endpoint lookup outages. Both now explicitly assert retryable HTTP 503 rather than a false 404; genuine missing-resource behavior remains covered separately.
- Additional direct-to-main commit: `f1fe28b1c266418ba3fa5d2e83cd5dd651f3b991`. Test execution remains pending because hosted Actions compute is exhausted.

## Rules for implementation

- Extend the existing LaylaFlow AI platform. Do not replace working modules or introduce parallel execution, queue, agent, accounting, or canvas engines.
- Implement only capabilities in the five requested phases and concrete gaps established by repository inspection.
- A feature is complete only when its UI, API/service, persistence, authorization, failure/recovery behavior, and relevant tests work together.
- Record each completed implementation job in Markdown with changed files and actual verification results.
- Work directly on `main`; no branches, pull requests, or merges.
- Do not label a feature production-ready when required runtime, integration, or authenticated E2E checks have not run.
- Never apply a migration to production as part of local or staging verification.

## Phase status

| Phase | Status | Gate |
|---|---|---|
| Phase 1 — Production foundation and core automation engine | **In progress; exit gate open** | Current local/disposable authenticated runtime/browser, SQL, nested recovery, instrumented AI budget, provider invoice reconciliation, and monitoring evidence must pass on one release candidate. Hosted checks remain post-phase. |
| Phase 2 — Advanced automation expansion | **Implementation active at owner direction; formal exit gate open** | Existing schedule, durable wait, queue fairness/dead-letter, diagnostics, connector lifecycle and snippet-versioning slices are being completed incrementally. Phase 1 certification remains open; no Phase 2 acceptance or runtime certification is claimed. |
| Phase 3 — Advanced AI expansion | **In progress; owner-directed out of sequence** | Phase 3 was started on 2026-11-07 at the owner's direction while Phases 1–2 remained open. Its readiness review identifies specific implementation and real-runtime evidence gaps; 2026-11-17 adds governed connected-app Tool sub-nodes and docs-assistant budget enforcement. Slice 53 adds atomic revocation of approved, unclaimed agent proposals with an owner/admin workspace control and append-only audit event; its SQL/API/browser tests are authored but unexecuted. Slice 54 adds adversarial coverage for broker tenant revalidation at provider dispatch and hostile RAG content through real ingestion, chunking, embeddings and retrieval; these new tests are authored but unexecuted. Slice 55 adds verified provider/adapter capability metadata, context/output limits, 1,536-dimension embedding compatibility, server-enforced per-task budgets, and Model Policy workspace visibility; unit/UI/browser tests are authored but unexecuted. |
| Phase 4 — Enterprise expansion | **Implementation documented complete; acceptance reconciliation pending** | `PHASE_4_ENTERPRISE.md` claims seven work packages plus billing, SSO, encryption, audit and observability. Reconcile its claims with current code, migrations, tests and runtime evidence; do not call production-ready from documentation alone. |
| Phase 5 — Ecosystem expansion | **Implementation documented complete; acceptance reconciliation pending** | `PHASE_5_ECOSYSTEM.md` claims marketplace, SDK, publisher security and supply-chain work complete. Reconcile current implementation, migration and runtime evidence before acceptance. |


## Repository checkpoint — 2026-11-21 (database migration verification)

- [x] Inventoried the current Supabase migration directory: 138 SQL migrations, latest 0139_webhook_delivery_lifecycle_reconciliation.sql, with no duplicate numeric version prefixes.
- [x] Inventoried all 51 files under supabase/tests. The canonical scripts/test-disposable-db.mjs now references all 51 exactly once; no test file is omitted or stale.
- [x] Added disposable PostgreSQL regression tests for migration 0137 (MFA recovery-code RLS, hashing/uniqueness and user-delete cascade), 0138 (webhook delivery identity constraints and access boundary), and 0139 (source-webhook FK, service-role-only reconciliation and safe attached-pending repair).
- [x] Expanded the canonical disposable database runner to include previously omitted SQL tests and to run the isolated SQL-CI harness after the execution-lease concurrency check.
- [x] Replaced the hand-maintained database-integration command list in .github/workflows/ci.yml with the same canonical migration/test runner, reducing drift between CI and local/cloud verification.
- [x] Added a manual Docker Cloud workflow and SDK runner. It uploads only Supabase config, migrations, SQL tests and database test scripts (no application source, .env files, Git metadata or dependencies); launches Docker's Shell kit; checks Docker Engine/Compose; uploads source; installs pinned Supabase CLI v2.122.1 and PostgreSQL client tools; then runs the canonical disposable suite. The sandbox is configured to delete itself after one hour as a fallback.
- Changed files: supabase/tests/0137_mfa_recovery_codes.sql, supabase/tests/0138_webhook_delivery_identity_ledger.sql, supabase/tests/0139_webhook_delivery_lifecycle_reconciliation.sql, scripts/test-disposable-db.mjs, scripts/run-docker-cloud-migrations.mjs, scripts/test-sql-ci.sh, docs/DOCKER_CLOUD_MIGRATION_TESTING.md, .github/workflows/ci.yml, .github/workflows/docker-cloud-migrations.yml.
- Commits include: 83019f35, fd2dc233, f4dd6a80, 843b6df0, 1d3c2498, f29e0bf2, f6d81cce, d0fbf87d, 0aa97cd0, b5b859ab, 6ad68cdf, fa88dbdb, 6261bde4, 7a46b0ee, b76ec627, 56b00409, c7501856, 7f83e3bc, 4798fc39, 3766d502, e7a78254, 8bbe4947, 8d672c63, 96fe56b8.
- Verification so far: GitHub read-back confirms the files and workflow changes. A directory comparison confirms all 51 SQL test files are listed exactly once. The latest automatic CI run on code checkpoint b5b859ab (run #2759) failed before any job step: all three jobs report runner_id 0, blank runner names, and zero steps. This is consistent with the existing runner-allocation blocker, not a migration-test result. No Docker Cloud sandbox has been launched and no PostgreSQL migration or SQL regression test has run yet. A non-billable local preflight mode is now available to authenticate and list kits before creating compute. The PowerShell guide documents masked PAT entry and the subsequent explicit paid run. The GitHub Actions alternative needs repository secrets DOCKER_ID and DOCKER_PAT; the PAT must have Docker Cloud Sandboxes access (sandbox:use).
- No hosted Supabase database, production migration, or deployment was used. Phase 1 certification remains open until the disposable PostgreSQL suite and the separate runtime/browser gates actually pass.

## Repository checkpoint — 2026-11-19 (P2 continuation)\n\n- Owner-directed P2 implementation has resumed on `main`; this does not close the Phase 1 certification gate or the P2 exit gate.\n- Added the queue/worker health and dead-letter workspace panel to the existing Execution History page. It consumes the existing org-scoped diagnostics and dead-letter endpoints, presents exact totals separately from bounded sampled metrics, isolates endpoint failures, and links dead-lettered runs to the existing execution detail/replay workflow.\n- Commits: `d8475fc971ee1cde829918e7a01fb44703311b25` (panel), `0a073f49f212d7cc78f7008829ccbffb7e206970` (Execution History integration), `942eb7cfe752a212400a9307a9df99ea38b371cf` (UI contract tests).\n- Source read-back from `main` confirmed all three files and the UI/API wiring. The new test file has not been executed; no build, browser E2E, disposable database, CI runner, hosted Supabase, migration, or deployment was run.
- Continued P2 scheduling work: fixed numeric-base stepped cron expressions (`5/10`), rejected malformed slash syntax, implemented standard cron OR matching when both day-of-month and weekday are restricted, and reused one timezone formatter per occurrence search. Regression cases added to `src/__tests__/166-schedule-policies.test.ts`. Commits: `38b90715`, `ae8542f2`, `9870125`, `d24fe508`, `9a2379fa`, `8695c34`, `26f7a060`.\n\n## Repository checkpoint — 2026-11-18

- Latest inspected `main` code checkpoint: `c9784cd13e52712a5afa1b7c75940315ce2ce8d2`. Since the previous checkpoint (`0090485`), the collaboration work package landed in full (slices A1–A3 and B2: member identity fix, invitation lifecycle, member suspension, audit-log reader, structured domain audit events) plus two canvas styling slices (explicit True/False branch labels; completed-path visual distinction with the stroke-width contract re-pinned). A fresh full quality-gate pass ran on this exact checkpoint — recorded in the final register entry below. Canvas browser runtime verification remains pending (no local Supabase/Redis in this environment).

## Repository checkpoint — 2026-11-17

- Latest inspected `main` commit: `ada9b3ee35224312054ccaa01805aac249ce423e` (2026-11-17 12:30 UTC), adding governed connected-app Tool sub-nodes to AI workflow steps.
- Recent expansion also includes sandboxed QuickJS execution, Git Sync, error workflows/replay-from-step/data stores, Flutterwave and M-Pesa billing, audit-chain concurrency/verification, AI Chat review flow, docs-assistant budget enforcement, and Workflow Doctor rate-limit diagnostics.
- The previous phase table and November 7 remaining-work snapshot are superseded by the updated master register `docs/REMAINING_WORK_ALL_PHASES.md`. Historical implementation records below remain intact.
- Phase 2 must not be described as untouched: implementation slices exist, but its formal scope and exit evidence remain open. Phase 3 was deliberately started out of order at the owner's direction. Phase 4 and Phase 5 phase documents claim implementation completion, while this status register previously said not started; their current state is now explicitly **implementation documented complete; acceptance reconciliation pending**.
- Latest commit status query returned no status checks. The last clearly documented full quality and disposable-database pass remains CI run #120 on 2026-11-05; production smoke and authenticated hosted E2E were skipped. Focused tests added in later commits are not evidence of a fresh full-suite pass on current main.
- LaylaFlow has no hosted Supabase project by owner instruction. Continue using local/disposable infrastructure only through all five development phases; no remote project, migration or deployment.

### Latest Phase 1 work — 2026-11-07

- Hardened provider invoice identity validation in the normalized CSV parser and database import RPC; embedded control characters in invoice and line-item IDs are rejected.
- Added parser and disposable SQL regression tests. They are committed but not executed in this continuation.
- The master [remaining-work register](REMAINING_WORK_ALL_PHASES.md) now includes the current remaining checklist for all five phases. Phase 1 is the only active phase; Phases 2–5 remain blocked in sequence.

See [REMAINING_WORK_ALL_PHASES.md](REMAINING_WORK_ALL_PHASES.md) for the master checklist, [PHASE_1_PRODUCTION_FOUNDATION.md](PHASE_1_PRODUCTION_FOUNDATION.md) for Phase 1, and the detailed not-yet-started phase plans: [Phase 2](PHASE_2_ADVANCED_AUTOMATION.md), [Phase 3](PHASE_3_ADVANCED_AI.md), [Phase 4](PHASE_4_ENTERPRISE.md), and [Phase 5](PHASE_5_ECOSYSTEM.md).

## Phase 1 — Completed implementation foundations

### Infrastructure sequencing correction (2026-11-05)

- User clarified that no Supabase account has been created for LaylaFlow and that they intend to create one only after all five development phases are complete.
- Do not restore, provision, connect, migrate, or use any remote Supabase project during Phases 1–5.
- The previously connected Supabase project is not LaylaFlow infrastructure and must not be described as its staging or production database.
- Continue using local/disposable Supabase for migration and SQL integration tests; retain migration files for post-phase provisioning.
- Hosted deployment, hosted secrets, and remote migration verification are deferred until all five phases are complete and the user creates the account/project.


- Execution replay/step inspection and persisted checkpoints are implemented; end-to-end staging behavior remains to be proven.
- Canvas undo/redo, multi-select drag persistence, clipboard copy/paste, and auto-layout foundations are implemented.
- Versioned standard-rate pricing and integer micro-USD arithmetic are implemented.
- Shared AI budget reservation/finalization is wired through the identified agent, RAG, workflow AI, knowledge ingestion, metered integration, and custom connector paths; runtime provider verification remains outstanding.
- Provider request-ID attribution and request-level invoice reconciliation are implemented; real provider invoice export validation remains outstanding.
- Invoice SQL tests cover duplicate import idempotency, credits, exact matches, missing IDs, and ambiguous IDs.

### Latest main verification — 2026-11-05

- **Commit:** `5cc8372e6a3f9b5c616899bd96f1a5678ab41285`
- **CI run #120:** https://github.com/jyinka66/laylaflow/actions/runs/42112886753
- **Quality job:** passed — production verification, lint, TypeScript, focused AI pricing/invoice/money/request-body/retry/monitor tests, full Bun suite, and production build.
- **Database integration job:** passed — disposable local Supabase started, all migrations applied, invoice/stale-recovery/concurrent-lease SQL tests passed, and local Supabase stopped cleanly.
- **Production smoke:** skipped due missing staging deployment/secrets.
- **Authenticated multi-user browser E2E:** skipped due missing staging deployment/authentication secrets.
- **Release-readiness:** skipped.
- **Staging/live migration:** not performed.

The earlier run #119 failed on the pre-correction invoice reconciliation fixture; run #120 validates the corrected main commit. A green local database integration job does not constitute a staging migration.

### Job 4 — Phase 1 replay, canvas, nested cancellation, and AI accounting completion work (2026-11-06)

Implemented directly on `main`:

- Enforced explicit side-effect acknowledgement at the replay service boundary; the API route passes the validated acknowledgement and regression tests cover missing confirmation.
- Added a real local runtime scenario for persisted condition-branch decisions, successful selected-node output, skipped-node reason, and confirmed replay.
- Fixed bounded canvas clipboard construction so edges cannot reference nodes omitted by the 100-node selection cap; added helper-level regression coverage.
- Fixed Dashboard New Workflow to persist a workflow in the selected/first project before entering Canvas; added store-level regression coverage for the creation API call and selected workflow state.
- Made nested cancellation idempotent and capable of traversing already-cancelled descendants to repair partial cancellation; added source regression coverage and repeated-cancel runtime assertion.
- Added a hard worker-restart runtime scenario: stop the worker during a parent/child run, mark the durable leases stale, restart the worker, verify parent reattachment to the exact persisted child, and ensure the child's in-flight operation fails closed with an unknown outcome instead of being duplicated.
- Expanded local instrumented AI E2E across RAG embedding/completion, workflow AI node failure, managed OpenAI chat/embedding integrations, custom-connector AI success/failure, and budget-exhaustion denial before outbound calls.
- Added a local-only loopback path for managed OpenAI integration tests and custom connector AI tests. Both are constrained to the exact configured `LAYLAFLOW_LOCAL_AI_BASE_URL`; public connector URL validation remains strict.
- Preserved provider request IDs from response IDs and `x-request-id` headers for managed OpenAI completion and embedding integrations.
- Corrected integration API error mapping so budget denial returns 403 and budget-service unavailability returns 503.
- Added controlled local health-alert delivery/recovery tests to the runtime-integration job.
- Expanded the authenticated Playwright browser E2E to create a workflow in the dashboard, add nodes through the palette, exercise clipboard and undo/redo, auto-layout, save, reload, and verify persisted graph restoration.
- The local instrumented provider receiver now checks the durable budget ledger at request arrival, proving reservation-before-outbound ordering for every exercised AI request.
- Added explicit local-provider support for the `openai_completion` and `rag_query` workflow node executors; the workflow engine attributes those reservations to the local provider in test mode, and the RAG node retains embedding/completion usage and request IDs in its persisted output. Runtime E2E now checks success and provider-failure reservation retention for both node types.
- Expanded invoice parser and SQL fixtures to cover refund, adjustment, and discount categories and their contribution to unallocated actual invoice totals.

**Changed areas:** `src/services/execution-engine.ts`, `src/app/api/v1/executions/[id]/replay/route.ts`, `src/lib/canvas-editing.ts`, `src/components/canvas/canvas-editor.tsx`, `src/services/custom-connector-url.ts`, `src/services/node-executor-registry.ts`, `src/services/integration-manager.ts`, `src/services/connectors/openai-extra.ts`, `src/app/api/v1/integrations/[key]/execute/route.ts`, `scripts/e2e-smoke.mjs`, `scripts/monitor-health.test.mjs`, `.github/workflows/ci.yml`, and associated tests.

**Verification status:** tests have been authored and wired into local runtime/CI, but they have not been executed in this session. Do not mark these paths passed until the disposable runtime and relevant test jobs actually complete. Real provider invoice reconciliation remains blocked on sanitized invoice exports.

## Phase 1 — Existing implementation references

- Canvas editing: `src/lib/canvas-editing.ts`, `src/components/canvas/canvas-editor.tsx`, `src/__tests__/60-canvas-editing.test.ts`, `docs/PHASE_1_CANVAS_EDITING.md`.
- Execution replay: `docs/PHASE_1_EXECUTION_REPLAY.md`.
- AI pricing and accounting: `src/services/ai-pricing.ts`, `src/services/ai-budget.ts`, `docs/AI_PRICING_CATALOG.md`, `docs/AI_INVOICE_RECONCILIATION.md`.
- Invoice SQL verification: `supabase/tests/0043_ai_provider_invoice_reconciliation.sql`.
- Production/staging verification: `docs/PHASE_1_PRODUCTION_FOUNDATION.md`.

### Job 3 — Launch-readiness fixes: Virtual Office load, Run/Activate flow, canvas click-to-add (2026-11-06)

Found by code inspection of the Virtual Office, canvas drag-and-drop and job-start paths (code was read, not executed against a live Supabase project).

- **Fixed — Virtual Office failed on every load after the first.** `GET /api/v1/virtual-office` read the office back with a `revision` column that does not exist on `virtual_offices`, so any organization whose office already existed got a 500. The office lookup is now `ensureVirtualOffice()` in `src/lib/virtual-office.ts`, selecting only real columns. Regression test: `src/__tests__/74-virtual-office-provisioning.test.ts` (fails 3 of 4 when the bad column is reintroduced).
- **Fixed — a new workflow could never be run from the UI.** Workflows are created inactive (`create_workflow_with_version` hard-codes `is_active = false`), the execute route required an active and valid workflow, and no screen set a workflow active (manual runs of inactive workflows are now allowed, see Job 6). Run also failed silently because the store swallowed every error. Changes: an Active switch in the canvas top bar; Run saves unsaved edits first, explains invalid or inactive workflows (with a one-click Activate action) and confirms when a run starts; `saveWorkflow`, `updateWorkflow` and `runWorkflow` now show the server's error message and `saveWorkflow` refreshes the workflow's validity from the save response. Return values are unchanged. Backend gating was unchanged at the time (changed in Job 6). Tests: `src/__tests__/75-workflow-run-feedback.test.ts`.
- **Added — click, tap or Enter on a palette item adds the node** at the centre of the canvas and selects it. HTML5 drag-and-drop does not fire from touch screens, so this is the only way to add nodes on a phone. It reuses the same catalog validation as drop. Drag-and-drop is unchanged.
- **Added — unsaved-changes warning** on browser tab close or reload. In-app page switches are not guarded.
- **Fixed — webhook triggers could not fire either.** The webhook handler rejects calls to an inactive workflow with a 409 and nothing could activate a workflow; the Active switch above makes webhook-triggered workflows usable.
- **Fixed — template install gave no feedback.** The Automation Platform "Install" button had no error handling (a non-admin's 403 became an unhandled rejection) and named every install "Installed workflow". It now shows success or the server's error and uses the template's name. Installed templates are created inactive and invalid (`install_workflow_template` hard-codes both), so Run saves once to let the server validate them before reporting errors (`src/lib/workflow-run-gate.ts`, tests in `src/__tests__/76-workflow-run-gate.test.ts`).
- **Changed files:** src/lib/virtual-office.ts, src/app/api/v1/virtual-office/route.ts, src/lib/store.ts, src/lib/workflow-run-gate.ts, src/components/canvas/canvas-editor.tsx, src/components/canvas/node-palette.tsx, src/components/automation/automation-hub-page.tsx, plus the three test files above.
- **Verification (local, Bun 1.4.4):** typecheck, lint (0 errors, 122 warnings, none added), `verifyProduction`, all `test:*` scripts and `bun test` (see the CI result on the merge commit) exit 0; `bun run build` exits 0 with the Google Fonts import temporarily stubbed (reverted). **Not run in a browser:** the Active switch, Run toasts and click-to-add are covered by typecheck, build and store-level tests but have not been exercised in a rendered UI.

Open findings from the same inspection (items fixed in Job 6 are removed):

- **Virtual Office:** cells of removed members stay occupied; the realtime token is read once and never refreshed; any org member can spoof `desk-updated` broadcasts and cursor identities; GET writes (upsert plus provisioning RPC) and every `desk-updated` makes all clients refetch; no route-level tests for the desk PATCH 403/404/409 paths (the error mapping itself is unit-tested).
- **Canvas:** deleting N nodes and each property-panel keystroke are separate undo steps; duplicate trigger nodes are allowed; pasted or undone graphs skip connection validation; no live connection feedback (`isValidConnection`), no edge labels, no autosave; `panOnDrag={[1, 2]}` prevents touch panning.
- **Job start:** the dashboard has a four-step onboarding checklist and the webhooks page shows the endpoint URL, signing secret and copy buttons. Gaps confirmed in code and still open: the onboarding "Run a test" step opens the first workflow in the list, which is not necessarily runnable; the top-bar Run always sends empty trigger data; the template-install success message does not link to the new workflow. Not checked: whether the webhooks page warns about an inactive workflow, behaviour when the worker or Redis is unavailable, schedule creation, and the AI workflow draft flow end to end.

### Job 4: MCP server, read-only slice 1 (2026-11-06)

Requested direction: LaylaFlow should have its own MCP support, built in-house, so other platforms can plug into LaylaFlow and LaylaFlow can use any MCP server. This job is the first slice of the server side. It extends the existing service API token system; it adds no parallel auth, execution or queue system. It was started at the product owner's direction while the Phase 1 exit gate is still open.

- **Added:** `POST /api/v1/mcp` (JSON-RPC 2.0 over POST) with `initialize`, `ping`, `tools/list` and `tools/call`; tools `list_workflows` and `get_execution`, both read only. Usage and limits are in `docs/MCP_SERVER.md`.
- **Authorization:** new `mcp:access` token scope as the coarse gate (the wrapper maps scopes by verb, and every MCP call is a POST); each tool re-checks its own `*:read` scopes; invisible tools look like unknown tools; session logins are refused; per-token rate limit; Origin validation; every tool call audited with the token id.
- **Changed files:** src/lib/api-token-scopes.ts, src/components/settings/api-tokens-page.tsx (MCP endpoint scope group and "Access" label), src/services/mcp-protocol.ts, src/services/mcp-tools.ts, src/app/api/v1/mcp/route.ts, src/app/api/v1/docs/openapi.generated.json, src/__tests__/77-mcp-server-protocol.test.ts, src/__tests__/78-mcp-endpoint-integration.test.ts, docs/MCP_SERVER.md.
- **Verification (local, Bun 1.4.4):** typecheck, lint (0 errors, no new warnings in changed lines), `verifyProduction`, `openapi:check` and `bun test` (401 pass, 0 fail, up from 353) exit 0. Test 78 drives the real route handler, real token verification and the real scope gate against an in-memory database holding two organizations, and was mutation checked: removing the org filter from `list_workflows` makes it fail. Not run: a real MCP client against a deployed instance, a staging database, load or abuse testing, or the CI result for the commit (see the main CI run).
- **Open, not built:** workflow-running tools, SSE transport, OAuth client authorization, and the whole MCP client side (registry, vault credentials, safe outbound calls, approval for write tools).

### Phase 1 continuation — nested workflow trust boundary and local runtime E2E (2026-11-06)

- Hardened `__laylaflow_subflow_depth` as an internal execution-control field. External trigger payloads have the marker removed; child executions require a positive safe integer within the configured maximum, with legacy missing values defaulted to depth 1.
- Added regression tests for forged external values, valid child depths, invalid/fractional/out-of-range values, and the execution-start enforcement point.
- Added local authenticated E2E bootstrap: register a temporary owner through the real auth route, invite a second member through the real organization-members API, set the invited user's password only in disposable local Supabase, and run the existing two-user workflow/collaboration checks.
- Added a `runtime-integration` CI job that starts disposable Supabase and Redis, builds and starts the production app and worker, waits for a healthy dependency probe, and runs API plus two-browser E2E, including successful nesting to depth 3, fail-closed rejection of depth 4, and Agent Playground calls to an instrumented local provider for success/failure accounting and pre-call budget denial. The release-readiness job now depends on this local runtime job.
- **Changed files:** `src/services/execution-queue-routing.ts`, `src/services/execution-engine.ts`, `src/__tests__/65-subworkflow-queue-routing.test.ts`, `scripts/e2e-smoke.mjs`, `.github/workflows/ci.yml`, `src/services/ai-orchestrator.ts`, `docs/PHASE_1_SUBWORKFLOW_DEPTH_FIX.md`, `docs/PHASE_1_PRODUCTION_FOUNDATION.md`, `docs/REMAINING_WORK_ALL_PHASES.md`.
- **Verification:** pending CI run `42229585981` for commit `c9e81b1167580c1baee26a66830705687eb1ac2c`. Earlier current-main checks have not yet completed. No hosted Supabase, Vercel, remote migration, or production deployment was used.
- **Remaining:** runtime CI must prove local auth bootstrap, Redis-backed worker execution, health, workflow idempotency, Realtime collaboration, and browser presence. Nested parent/child cancellation, concurrent nested parents, interrupted-child recovery, other AI execution paths beyond Agent Playground, real provider invoice export reconciliation, and local monitoring/alert integration remain open.

### Job 5: MCP server, run_workflow slice 2 (2026-11-06)

Second slice of the MCP server. Adds the first tool with side effects, kept opt-in and narrow.

- **Added:** `run_workflow` MCP tool; `mcp:execute` token scope; per-token workflow allowlist (`api_tokens.mcp_allowed_workflow_ids`, migration `0056_api_token_mcp_workflow_allowlist.sql`, default empty, capped at 50); token creation validates the grant and that every listed workflow belongs to the organization; token settings page shows a workflow picker when "Run workflows" is ticked. Behaviour and rules are in `docs/MCP_SERVER.md`.
- **Safety properties:** fail closed on an unreadable allowlist; one message for every denial reason so ids cannot be probed; idempotency key required and namespaced per token; shared per-user execution rate limit; engine gates (active and valid) unchanged; audit entry per run. `verifyApiToken` was not changed, so existing tokens never depend on the new column.
- **Changed files:** src/lib/api-token-scopes.ts, src/app/api/v1/api-tokens/route.ts, src/components/settings/api-tokens-page.tsx, src/services/mcp-run-tool.ts, src/services/mcp-tools.ts, supabase/migrations/0056_api_token_mcp_workflow_allowlist.sql, supabase/tests/0056_api_token_mcp_workflow_allowlist.sql (wired into `.github/workflows/ci.yml` and `package.json` test:db), src/__tests__/77, 78 and 79 MCP tests, docs/MCP_SERVER.md.
- **Verification (local, Bun 1.4.4):** typecheck, lint (0 errors, no new warnings), `verifyProduction`, `openapi:check` and `bun test` exit 0. The migration and its SQL test were run on a real Postgres engine (PGlite): it applies twice cleanly, the default is empty, the 50-workflow cap is enforced, and the SQL test fails when the default is removed. Disabling the allowlist check makes the unit test fail. **Not run:** the migration against a local Supabase stack (CI does this), the picker in a rendered browser, a real MCP client, a run against a real workflow, or the CI result for the commit (see the main CI run).
- **Open:** approval gates for MCP-started runs, retry and cancel tools, SSE transport, OAuth client authorization, and the MCP client side.

### Job 6: Manual run of inactive workflows, canvas selection, Virtual Office drag fixes (2026-11-06)

- **Changed — manual runs no longer need an active workflow.** A manual run from the UI is a test run: activation now gates only webhooks, schedules, sub-workflows and API/MCP runs. `executionGate` (`src/lib/workflow-run-gate.ts`) is the single rule; `POST /workflows/:id/execute` allows inactive only for `triggerType: manual` from a signed-in user (never for API tokens) and returns 409 for inactive and 400 for invalid instead of a generic 500. The engine takes an explicit `allowInactive` flag. The Run toast still offers Activate. Invalid workflows are still refused.
- **Fixed — canvas selection was lost on every move or edit.** The store-to-React-Flow sync rebuilt nodes without `selected`/`measured`; `preserveFlowNodeState` now carries them over for surviving nodes. The property panel follows selection (`propertyPanelNodeId`: one selected node opens it, several close it), so Ctrl-click and box selection are reliable.
- **Fixed — Virtual Office:** the occupied-cell error now says the spot is taken (409 `CELL_OCCUPIED`; 40001 stays "changed in another session"), and the client refuses an occupied cell before any request; the drop cell is computed from the browser's resolved grid tracks and gaps, so deeper rows land correctly; desks drag with pointer events (mouse, touch, pen) from a handle, with a visible drop target, and arrow keys move a desk (Escape cancels). Only owners/admins or the desk's owner can move a desk.
- **Fixed — after a page reload the login form was shown to a signed-in user;** `restoreSession` now leaves the login pages.
- **Changed files:** src/lib/workflow-run-gate.ts, src/services/execution-engine.ts, src/app/api/v1/workflows/[id]/execute/route.ts, src/components/canvas/canvas-editor.tsx, src/lib/canvas-graph.ts, src/lib/virtual-office.ts, src/app/api/v1/virtual-office/desks/[deskId]/route.ts, src/components/virtual-office/virtual-office-page.tsx, src/lib/store.ts; tests 75, 76, 80 (real execute route with an API token), 81 (selection sync), 82 (grid maths and error mapping).
- **Verification (local, Bun 1.4.4):** typecheck, lint (0 errors, no new warnings), `verifyProduction`, all `test:*` scripts and `bun test` (455 pass) exit 0; build exits 0 with the Google Fonts import temporarily stubbed (reverted). **Rendered-browser checks** (Playwright Chromium, dev server, API mocked with `page.route`): Virtual Office 16/16 including a real CDP touch drag; canvas 19/19. Reverting the selection sync fails 5 of those checks, so they do detect the bug. **Not verified:** anything against real Supabase/Redis/worker (the mocked API means no real execution happened), and the browser scripts are not in the repo.
- **Still open:** swapping desks (needs a migration and an authorization decision, since a swap moves another member's desk), duplicate triggers, undo granularity, `isValidConnection` feedback and edge labels, autosave, realtime token refresh and broadcast spoofing, and the webhooks-page warning for inactive workflows.

### Job 6: MCP client registry, slice 3 (2026-11-07)

First slice of LaylaFlow as an MCP client: a per-organization registry of external MCP servers. Registry only. Nothing connects to or calls a registered server yet.

- **Added:** `mcp_servers` table (migration `0059_mcp_servers.sql`; `0057` and `0058` were taken by other work while this was in progress), routes `GET/POST /api/v1/mcp-servers` and `GET/PATCH/DELETE /api/v1/mcp-servers/{id}`, registry rules in `src/services/mcp-server-registry.ts`. Rules and routes are in `docs/MCP_SERVER.md`.
- **Safety properties:** session login only (service API tokens are denied by default, and a test with a fully scoped token confirms it); owner or admin for every write; https only with public-address checks at registration; credential encrypted with the vault key and never selected by any read path; database constraint keeps auth type and stored credential consistent; changing host or auth type requires re-sending the secret; header names that could carry a credential are restricted; 25 servers per organization.
- **Changed files:** src/services/mcp-server-registry.ts, src/app/api/v1/mcp-servers/route.ts, src/app/api/v1/mcp-servers/[id]/route.ts, src/lib/validations.ts, src/lib/db.ts, src/app/api/v1/docs/openapi.generated.json, supabase/migrations/0059_mcp_servers.sql, supabase/tests/0059_mcp_servers.sql (wired into `.github/workflows/ci.yml` and `package.json` test:db), src/__tests__/80-mcp-server-registry.test.ts, docs/MCP_SERVER.md.
- **Verification:** see the gate results recorded with the commit. The migration and SQL test were run on a real Postgres engine (PGlite): applies twice, rejects http URLs, inconsistent auth, duplicate keys and bad header names, and the SQL test fails when the auth consistency constraint is removed. Removing the host-change rule makes two tests fail. **Not run:** the migration against a local Supabase stack (CI does this), the routes with a real session login and database, DNS resolution against live hosts, or any UI. There is no settings page for the registry yet.
- **Open:** connecting to and calling registered servers, a settings page, approval for write tools, workflow and agent integration.

## Phase 2 — Advanced automation expansion

Existing foundations: `src/services/execution-engine.ts`, `src/services/queue-manager.ts`, `src/services/execution-worker.ts`, `src/services/dag-validator.ts`, `src/services/workflow-template.ts`, `src/services/integration-manager.ts`, and `src/services/connector-sdk.ts`.

Status: **Not started as a phase.** Remaining work includes gap inventory, advanced orchestration semantics, durable scheduling/wait-resume, queue fairness/backpressure/recovery, nested subworkflow lifecycle, reusable component contracts/versioning, integration lifecycle hardening, workflow diagnostics, and end-to-end failure/recovery tests. Extend existing modules; do not create parallel engines.

## Phase 3 — Advanced AI expansion

Existing foundations: `src/services/agent-service.ts`, `src/services/ai-orchestrator.ts`, `src/services/agent-tool-broker.ts`, `src/services/ai-models.ts`, `src/services/rag-service.ts`, `src/services/knowledge-base-ingestion.ts`, and `src/services/ai-budget.ts`.

Status: **In progress (first slice done, 2026-11-07).** Governed model routing/fallback exists for the agent run endpoint only (see [PHASE_3_ADVANCED_AI.md](PHASE_3_ADVANCED_AI.md) 3.5). Memory (persisted, with an API) and bounded delegation are usable from the agent run route as opt-in flags (slices 4b, 5). Remaining work includes child-run provenance storage, policy-limited autonomous execution, memory persistence and retrieval integration, routing for the other AI paths, agent evaluation, and adversarial security/runtime tests. Existing budget, approval, tool, and tenant controls must remain authoritative.

## Phase 4 — Enterprise expansion

Existing foundations include organization/membership and authorization schema, approval inbox and agent action lifecycle, append-only execution action audit, and Virtual Office/Realtime collaboration.

Status: **Not started as a phase.** Remaining work includes organization/member lifecycle verification, a complete role/authorization matrix, tenant isolation across APIs/RPCs/jobs/storage/Realtime, API token lifecycle, approval concurrency/expiry/revocation, audit retention/redaction, Virtual Office authenticated browser verification, and offboarding/revocation tests.

## Phase 5 — Ecosystem expansion

Status: **Not started as a phase.** First inventory existing connector catalog, templates, API/client helpers, and extension points. Remaining work includes marketplace lifecycle, publisher identity/review, SDK contracts/examples/versioning, safe extension manifests and permission scopes, package integrity/provenance, revocation, supply-chain controls, and staging installation/upgrade/rollback tests.

## Authoritative remaining-work checklist

See [REMAINING_WORK_ALL_PHASES.md](REMAINING_WORK_ALL_PHASES.md). Update it and this document after each completed implementation job. Do not advance to the next phase until the preceding phase's exit gate is satisfied.

### Phase 1 continuation — invoice import validation and worker lifecycle (2026-11-06)

- **Fixed — invoice dimension fixtures were not testing CSV rows.** The extended invoice parser fixtures used literal backslash-n sequences, causing the parser to see a malformed/single-row input instead of distinct billing lines. Replaced them with real row delimiters.
- **Hardened — invoice dimension validation parity.** The SQL import RPC now rejects empty JSON object keys just as the TypeScript parser does. Added a parser regression for empty keys and an assertion that the database import guard enforces the same rule.
- **Fixed — duplicate worker shutdown handlers.** The worker entrypoint previously registered queue-manager crash-recovery signal handlers and then registered a second set of SIGTERM/SIGINT handlers that also closed the queue manager. The entrypoint now owns shutdown, and its memoized promise ensures repeated signals do not race multiple queue/Redis closes. It still stops the stuck-execution cleanup timer before closing the queue manager.
- **Changed files:** `src/__tests__/46-ai-invoice-reconciliation.test.ts`, `supabase/migrations/0058_ai_invoice_billing_dimensions.sql`, `src/worker.ts`, `docs/PHASE_1_PRODUCTION_FOUNDATION.md`.
- **Commits:** `b6a9cbd`, `0dae61a`, `87a944e`, `92d68ad`, `bc1beef`, and this documentation update.
- **Verification:** implementation and regression tests are committed, but these latest changes have not been executed in this session. No CI status review was performed. Real provider invoice exports are still required to prove provider-native field mapping and actual billing reconciliation; no actual charges have been fabricated. No hosted Supabase or deployment was used.
### Phase 1 continuation — versioned AI pricing correction (2026-11-06)

- Verified Anthropic's official pricing page and corrected cached-input rates: Claude Sonnet 5.5 from $0.20 to $0.10 per million cached tokens; Claude Opus 5.5 from $0.40 to $0.20. Cache-write rates were already correct.
- Advanced the pricing catalog to `laylaflow-usd-standard-2026-11-06-v4`, updated its review date, and added exact micro-USD assertions for both corrected model rates.
- Source: https://platform.claude.com/docs/en/about-claude/pricing.
- **Changed files:** `src/services/ai-pricing.ts`, `src/__tests__/45-ai-cost-accounting.test.ts`, `docs/AI_PRICING_CATALOG.md`.
- **Verification:** code and regression assertions committed; not executed in this session. This corrects standard cache-read estimates only; provider invoice reconciliation still requires sanitized real invoice exports.
### Phase 1 continuation — invoice SQL regression and shutdown failure handling (2026-11-06)

- Added a disposable PostgreSQL regression case proving the invoice import RPC rejects empty provider-dimension keys; this exercises the SQL guard rather than only asserting its source text.
- Updated the invoice reconciliation guide to document all extended normalized columns (`billing_category`, `region`, `tier`, `rate_type`, `description`, and bounded `dimensions`) and explicitly prohibit guessing when a provider line combines multiple request IDs.
- Hardened worker shutdown failure handling: if queue/Redis closure fails, the worker logs the failure and exits nonzero instead of remaining alive with a rejected shutdown promise.
- **Changed files:** `supabase/tests/0043_ai_provider_invoice_reconciliation.sql`, `docs/AI_INVOICE_RECONCILIATION.md`, `src/worker.ts`.
- **Commits:** `20aacc8`, `c852ca7`, `7dfde5f`.
- **Verification:** test and implementation changes are committed but not executed in this session. No CI checks were run or reviewed.

### Phase 1 continuation — worker restart harness process ownership (2026-11-06)

- Fixed a reliability hole in the hard-restart runtime scenario: CI stores the PID returned by the `bun run worker` package-script invocation, which may be a wrapper. Killing only that PID can leave the actual worker child alive and cause two workers to consume the same queue after restart.
- Added `scripts/worker-process-tree.mjs` to discover descendants from the process table, terminate deepest descendants before the wrapper, and wait for process exit. The E2E restart path now uses it and starts the replacement directly as `bun src/worker.ts`, so the rewritten PID file points to the actual worker process.
- Added deterministic tests for nested process trees, sibling isolation, unrelated processes, and invalid PIDs, plus `.d.mts` declarations for TypeScript consumers.
- **Changed files:** `scripts/worker-process-tree.mjs`, `scripts/worker-process-tree.d.mts`, `scripts/e2e-smoke.mjs`, `src/__tests__/66-worker-process-tree.test.ts`.
- **Verification:** code and tests are committed but not executed in this session. No CI workflow or CI status was changed or reviewed. The process restart scenario still requires execution in its disposable local runtime environment.

### Phase 1 continuation — invoice timestamp boundary validation (2026-11-06)

- Hardened normalized invoice CSV period parsing to reject year zero and timezone offsets outside the supported ISO-8601 maximum of 14:00. Previously these values could pass the JavaScript date parser and fail later at PostgreSQL timestamptz conversion.
- Added regression coverage for year zero, invalid +14:01, and valid +14:00 boundaries.
- Added provider-native reconciliation guidance from official documentation: OpenAI monthly Cost data exports must use Line item grouping, all projects, UTC service dates and daily intervals; OpenAI and Anthropic organization cost APIs are aggregate reports, not request-level charges. Anthropic Priority Tier costs are not included in its Cost API and require the usage endpoint. Aggregate charges remain unallocated unless exact request attribution is present.
- **Changed files:** `src/lib/ai-invoice-csv.ts`, `src/__tests__/46-ai-invoice-reconciliation.test.ts`, `docs/AI_INVOICE_RECONCILIATION.md`.
- **Verification:** implementation and tests committed but not executed in this session. Provider-native export adapters and request-level reconciliation still require sanitized real provider exports; no invoice amounts have been fabricated.

- **Process exit edge case:** the restart helper now treats Linux zombie/exited process states as stopped, rather than waiting for `kill(pid, 0)` to fail. This avoids false restart timeouts when a killed orphan is awaiting reaping. Commit: `148d59f`.

### Job 7: MCP client connect and tool discovery, slice 4 (2026-11-07)

- **Added:** `src/services/mcp-client.ts` (handshake, tool listing with pagination, bounded `callRemoteTool`) and `POST /api/v1/mcp-servers/:id/tools` for owner/admin discovery. No remote tool can be called over HTTP yet.
- **Verification (local, Bun 1.4.4):** typecheck clean, OpenAPI current (72 paths, 106 operations), 10 new tests pass; `bun test` is 505 pass and 22 fail, the same 22 that fail on clean main. CI is not running (GitHub billing). Not tested against a real third-party MCP server.

### Job 8: MCP client tool grants and read-only calls, slice 5 (2026-11-07)

- **Added:** migration 0060 `mcp_server_tool_grants` (default deny), grant routes, `POST /api/v1/mcp-servers/:id/call`. Only admin-enabled, admin-classified read-only tools run; write tools are refused until approvals exist. Product owner chose the per-tool allowlist with approval for non-read-only tools.
- **Verification (local):** typecheck clean; 7 new tests; migration applied twice and SQL test run on PGlite with mutation checks (default-deny broken makes the test fail). Not run on a real Supabase or against a real third-party MCP server. CI is not running (GitHub billing).

### Job 9: MCP client approvals for non read-only tools, slice 6 (2026-11-07)

- **Added:** migration 0061 `mcp_tool_call_requests`, `/call` now queues non read-only tools, request list and approve/reject routes. At-most-once execution through one conditional update (verified on PGlite). Self-approval is allowed for now and documented as a decision to revisit.
- **Verification (local):** typecheck clean; 14 tests across grants and approvals; migration applied twice with behaviour and mutation checks on PGlite. Not run on real Supabase or against a real third-party MCP server. CI is not running (GitHub billing).

### Job 10: MCP servers settings page, slice 7 (2026-11-07)

- **Added:** Settings page for the MCP registry, tool grants and approval queue (owner/admin only), registered as the `mcp-servers` page. No backend change.
- **Verification (local):** typecheck clean, lint 0 errors, 7 new tests, rendered-browser run with a mocked API (17 checks pass). Not run against the real backend; not checked at phone width. CI is not running (GitHub billing).

### Phase 1 follow-up — invoice SQL regression fidelity (2026-11-07)

- Corrected invoice identity SQL fixtures to generate real newline/tab characters with PostgreSQL `chr(10)` and `chr(9)`; added a request-ID control-character regression.
- This fixes a test-quality defect: the prior doubled-backslash E-string fixtures represented literal backslash sequences and did not exercise the database validator's control-character branch.
- Commit: `51c1dd1`. The disposable SQL test has not been executed in this session; Phase 1 remains open.

### Phase 1 follow-up — invoice request-ID validation parity (2026-11-07)

- Added a parser regression rejecting a quoted provider request ID containing a newline, matching the SQL RPC test.
- Commit: `95a7ddc`. Regression tests are authored but have not been executed in this session.

### Phase 1 follow-up — versioned OpenAI pricing expansion (2026-11-07)

- Catalog v5 adds official standard rates for GPT-6 Astra, GPT-6.1 Sol, and GPT-6.1 Terra, including the 272K long-context bands and separate 30-minute/12-hour cache-write rates. GPT-6 Luna's cache-write entries now use the OpenAI lifetime names.
- Added unit and dependency-light runtime-script cases for standard/long context, 30-minute/12-hour cache writes, and rejecting cache-token totals that exceed prompt tokens.
- Commits: `aad89f1`, `963510a`, `bba8fe9`, `48bb5e1`, `42f0ce3`.
- Verification remains outstanding. OpenAI provider usage extraction does not yet supply cache-write lifetime counts; catalog rates do not constitute provider invoice reconciliation.

### Phase 1 follow-up — long-context pricing test correction (2026-11-07)

- Corrected GPT-6.1 Sol and Terra expected long-context totals: the higher rate applies to all tokens once the request exceeds 272K, not just the portion above the threshold.
- Commits: `581ea73`, `f97729a`. Expected values were checked arithmetically; runtime tests remain unexecuted.
### Phase 1 follow-up — exact OpenAI cache-token validation (2026-11-07)

- Replaced floating-point cache category addition with `BigInt` comparison; added a `Number.MAX_SAFE_INTEGER` regression to ensure aggregate cache counts cannot exceed reported prompt tokens through numeric rounding.
- Commits: `fda81af`, `3db1079`. Authored test not yet executed.


### Latest Phase 1 work — 2026-11-07 (continued)

- Fixed Anthropic cache-write lifetime total validation to use exact `BigInt` addition rather than potentially lossy JavaScript `Number` arithmetic.
- Added regression coverage through `extractAiUsageDetails` for complete and mismatched provider lifetime totals.
- Commits: `7664ce1` and `979412e`. Tests are authored but not executed in this continuation.


### Latest Phase 1 work — invoice reconciliation consistency

- Import POST now refreshes the same request-level reconciliation function used by GET, so matched/unallocated figures and counts are consistent after import.
- Added route regression coverage and corrected the control-character CSV fixture to include a real newline.
- Commits: `e12f207`, `0b2733c`, `491137d`. Tests authored but not executed.


### Latest Phase 1 work — AI usage total integrity

- Custom-connector and shared workflow AI budget paths now reject unsafe/fractional provider token totals and use exact integer addition before capping. Untrusted or incomplete usage falls back to the full reservation.
- Custom connector provider request IDs are screened for control characters before attribution persistence.
- Added regression coverage in `src/__tests__/43-ai-governance-budget.test.ts`.
- Commits: `c95bd5d`, `574a4ca`, `51554fd`, `9156d23`, `99d05e8`, `fa8b350`. Tests authored but not executed.

- Follow-up test-fixture correction: the source-level request-ID regex assertion now uses the correctly escaped TypeScript string literal (`6e6cb37`).

### Job 11: MCP Tool workflow node, slice 8 (2026-11-07)

- **Added:** `mcp_tool` node executor, registered in types, validation, node catalog, DAG validator, canvas and property panel. Read-only tools run; data-changing tools need an approved Human Approval step directly upstream, verified in `human_approvals`. No engine change: existing retry and replay rules already treat unknown node types as unsafe.
- **Verification (local):** typecheck clean, lint 0 errors, 12 new tests (fake dependencies). Not run against a real MCP server or database; canvas panel not opened in a browser. CI is not running (GitHub billing).

### Job 12: Approvers see the exact MCP arguments, slice 9 (2026-11-07)

- **Changed:** the engine records a hash and redacted preview of each downstream MCP Tool node's final arguments in the approval request (`request_data.downstreamActions`); the Approvals inbox shows the preview; the node refuses to run unless its final arguments match an approved hash. Small additive engine change (one spread in the approval request).
- **Verification (local):** typecheck clean, 15 tests in the MCP node suite. Not run against the real database or a real MCP server; inbox and canvas changes not opened in a browser. CI is not running (GitHub billing).

### Job 13: MCP read-only tools for AI agents, slice 10 (2026-11-07)

- **Added:** `mcpServerIds` on the agent run route (owner/admin). Agents get only admin-enabled read-only MCP tools, with fixed descriptions, rebuilt structural schemas, untrusted-result wrapping, call-time re-checks, rate limit and durable audit. Data-changing MCP tools are never offered to a model. Shared MCP lookups moved into `mcp-workflow-node.ts` helpers (behaviour unchanged).
- **Verification (local):** typecheck clean, 13 new tests, two deliberate mutations of the safety rules were caught by the tests. Not run against a real MCP server or model; no UI picker yet. CI is not running (GitHub billing).

### Job 14: MCP server picker in the agent playground, slice 11 (2026-11-07)

- **Added:** owner/admin-only "MCP server tools" card in the AI Agent playground (max 5 servers, only servers with read-only tools selectable), sends `mcpServerIds`; the playground now shows the API's own error message when a run is refused. No backend change.
- **Verification (local):** typecheck clean, 2 new tests, rendered-browser run with a mocked API (13 checks, owner and member). Not run against the real backend, a real MCP server or a real model; not checked at phone width. CI is not running (GitHub billing).


### Latest Phase 1 work — agent provider usage integrity

- Agent usage parsing derives OpenAI totals from validated prompt/completion counters; it no longer trusts a missing or inconsistent `total_tokens` value.
- Anthropic cache lifetimes and aggregates and OpenAI cached-token metadata fail closed when malformed. Multi-iteration aggregation uses exact integer sums and marks overflow as incomplete, retaining the reservation.
- Added regression coverage in `src/__tests__/44-ai-usage-attribution.test.ts`. Commits: `7ff425a`, `6c0893a`, `e9f625f`, `d93455c`, `a988aca`. Tests authored, not executed.


### Latest Phase 1 work — routed provider attribution

- Agent run audit persistence now updates the provider to the actual successful routed provider, alongside the actual model. This prevents a fallback run from being mislabeled with the initial provider in run history.
- Added route/audit regression coverage. Commits: `109fe31`, `d4678a1`, `0dae6af`. Tests authored, not executed.

- Follow-up: failed routed agent runs also record the last attempted provider/model in the audit row, rather than leaving the initial provider attribution (`c4169c6`, `ed220dc`). Regression coverage added; tests not executed.


### 2026-11-07 — Agent cache-lifetime usage propagation

- [x] Fixed a provider-accounting data-loss gap: the ReAct result contract now exposes OpenAI-compatible 30-minute and 12-hour cache-write counters already parsed and aggregated by the orchestrator.
- [x] Agent Playground completion now forwards both counters through the durable agent-run audit settlement into `finalizeAiRunBudget`, which persists them in the existing cache-dimension columns and uses them in the versioned cost estimator.
- [x] Added a regression test asserting the full orchestrator → API route → audit → budget settlement propagation for both cache-write lifetimes.
- Changed files: `src/services/ai-orchestrator.ts`, `src/services/agent-run-audit.ts`, `src/app/api/v1/ai/agent/run/route.ts`, `src/__tests__/44-ai-usage-attribution.test.ts`.
- Commits: `1447856`, `15a9898`, `4bcf69b`, `809ef99`.
- Verification: regression test authored but not executed in this continuation. This closes only the in-memory/API propagation gap; provider export validation and actual invoice matching remain open.


### 2026-11-07 — Cache usage dimensions propagated across governed AI paths

- [x] Extended the ReAct result contract and Agent Playground audit settlement to preserve OpenAI-compatible 30m/12h cache-write counters.
- [x] Extended RAG result typing and budget finalization for RAG query, workflow explain/generate, and execution diagnosis so both cache-write lifetime dimensions reach the existing persisted usage columns and pricing estimator.
- [x] Extended custom connector AI node settlement and managed integration usage extraction to preserve both lifetime dimensions.
- [x] Made the custom connector and managed integration usage totals add token dimensions with `BigInt` before conversion, failing closed when the exact total is outside the safe integer range.
- [x] Added source regression coverage for all affected routes and adapter settlement paths.
- Changed files: `src/services/ai-orchestrator.ts`, `src/services/agent-run-audit.ts`, `src/app/api/v1/ai/agent/run/route.ts`, `src/app/api/v1/ai/rag/query/route.ts`, `src/app/api/v1/ai/workflows/explain/route.ts`, `src/app/api/v1/ai/workflows/generate/route.ts`, `src/app/api/v1/ai/executions/debug/route.ts`, `src/services/node-executor-registry.ts`, `src/services/integration-manager.ts`, `src/__tests__/44-ai-usage-attribution.test.ts`.
- Commits: `1447856`, `15a9898`, `4bcf69b`, `809ef99`, `bb57756`, `82910f2`, `bb4d02b`, `8b61033`, `7eb9ac2`, `853f14a`, `2d023f7`, `90d4813`, `5fb2c5e`.
- Verification: regression tests authored but not executed in this continuation. This fixes propagation through the identified governed paths; provider-native invoice export validation, other provider-specific dimensions not represented by current APIs, and actual billed reconciliation remain open.


### 2026-11-07 — OpenAI cache token total normalization

- [x] Corrected quota-token aggregation in managed AI integrations and custom connector AI nodes: OpenAI prompt usage already includes cached prompt tokens, so cached-token dimensions are persisted for pricing but are not added a second time to the quota total. Anthropic cache read/write counts remain added to its non-cache input/output totals because Anthropic reports those dimensions separately.
- [x] Updated source regression assertions to guard against double counting.
- Changed files: `src/services/node-executor-registry.ts`, `src/services/integration-manager.ts`, `src/__tests__/44-ai-usage-attribution.test.ts`.
- Commits: `78a702c`, `44ec1f4`, `a07d047`.
- Verification: regression tests authored but not executed. Provider invoice exports and reconciliation validation remain open.


### 2026-11-07 — Fail-closed validation for cache usage dimensions

- [x] Hardened shared provider-usage extraction so a cache counter that is present but malformed, or conflicting aliases for the same counter, marks usage incomplete instead of being silently converted to zero.
- [x] Anthropic aggregate cache-creation usage remains unpriceable unless the 5m and 1h lifetime counters are both present and sum exactly to the aggregate.
- [x] Added regression coverage for malformed and conflicting cache metadata. Tests are authored, not executed.
- Changed files: `src/services/ai-budget.ts`, `src/__tests__/44-ai-usage-attribution.test.ts`.
- Commits: `1b06d17`, `d1fc83b`, `cb2e566`, `d701a68`.
- Remaining: actual provider invoice exports, invoice line matching, and runtime execution of accounting tests.


### 2026-11-07 — Explicit unmatched vs ambiguous invoice attribution

- [x] Added migration `0060_ai_invoice_match_classification.sql` with a versioned request-level reconciliation RPC that separately reports exact matched, unmatched (zero candidate runs), and ambiguous (multiple candidate runs) invoice line amounts and counts.
- [x] Preserved the total unallocated amount as the sum of unmatched and ambiguous lines; aggregate cost lines without request IDs remain unmatched/unallocated rather than being guessed onto runs.
- [x] Updated the owner/admin invoice API and governance UI to expose unmatched and ambiguous actual amounts and line counts separately.
- [x] Added regression coverage for the new migration, API RPC name and classification fields.
- Changed files: `supabase/migrations/0060_ai_invoice_match_classification.sql`, `src/app/api/v1/ai/governance/invoices/route.ts`, `src/components/settings/ai-governance-page.tsx`, `src/__tests__/46-ai-invoice-reconciliation.test.ts`.
- Commits: `14d2496`, `657b55f`, `3bb8812`, `b77b629`.
- Verification: tests authored but not executed; migration not applied to any hosted Supabase project. Real provider invoice exports are still required to validate source mappings and totals.


### 2026-11-07 — Native provider export adapters and explicit pricing profiles

- [x] Added an OpenAI Usage Dashboard Cost CSV adapter for daily line-item rows. It retains project/organization/API source dimensions and intentionally sets request_id to null because this aggregate cost export does not expose a stable per-request ID.
- [x] Added an Anthropic Organization Cost API row adapter. It converts the API's USD-cent decimal amounts into integer micro-USD, retains model, inference geography, workspace/cost/token type dimensions, and retains list-price amount separately as metadata; net amount is the amount imported into actual cost totals. Priority commitments are not fabricated from this endpoint.
- [x] Added owner/admin invoice API formats `openai_cost_csv` and `anthropic_cost_json`, retaining the normalized CSV import path. Both adapters require caller-supplied invoice identity and service period.
- [x] Added exact signed micro-USD export-total validation. When `expectedExportTotalUsd` is supplied, import is rejected if mapped lines do not equal the independent export subtotal. This check must compare like-for-like report scope (not a whole invoice containing separately billed items absent from the export).
- [x] Added versioned explicit rate-profile overrides to the pricing estimator. A profile's ID/version is included in pricingVersion; invalid profile rates fail closed. This enables exact regional, service-tier and negotiated rates when a trusted profile is supplied.
- [x] Third-party provider, tax, fee, credit, refund, discount and adjustment line items continue through the generic normalized importer with append-only unique invoice-line identities; Anthropic list_amount is retained as metadata and is not added to net actual cost, preventing gross+net double counting.
- [x] Added regression tests for OpenAI CSV mapping, Anthropic cost rows, native API format wiring, exact export totals, credits and versioned negotiated rate overrides.
- Changed files: `src/lib/ai-provider-export-mappers.ts`, `src/app/api/v1/ai/governance/invoices/route.ts`, `src/services/ai-pricing.ts`, `src/__tests__/46-ai-invoice-reconciliation.test.ts`.
- Commits: `feb8cef`, `fb63465`, `003b882`, `6604c85`, `648a469`, `e6272c1`, `6a6094e`, `99fcc63`, `dce4984`, `2aa6f06`, `da65e86`.
- Verification boundary: tests authored but not executed; no real OpenAI/Anthropic account exports have been supplied. The native adapters support aggregate export rows only and cannot produce request-level matching where source data lacks request IDs. Anthropic Priority Tier commitment fees, invoice taxes/credits and any third-party cloud markups must be imported from the corresponding invoice/billing line sources, not inferred from Cost API rows.
- Remaining: persist and select organization-specific effective-dated pricing profiles in the budget settlement path; validate exact native column/schema variants against sanitized real exports; test import + reconciliation SQL against disposable PostgreSQL/Supabase; reconcile a real export subtotal and full invoice including out-of-band adjustments; verify third-party provider invoice mapping and no double-counting with real billing examples.


### 2026-11-07 — Native export precision and disposable SQL coverage

- [x] Replaced binary floating-point provider amount conversion with bounded decimal parsing and BigInt scaling/rounding to integer micro-USD for both USD OpenAI exports and cents-denominated Anthropic Cost API rows.
- [x] Added a transactional disposable-database SQL test for migration 0060 covering exact request matches, zero-match/unmatched lines, multiple-match/ambiguous lines, credits and total unallocated arithmetic.
- [x] Wired `supabase/tests/0063_ai_invoice_match_classification.sql` into the existing local-only `test:db` script after migration reset. This does not run CI or connect hosted Supabase.
- [x] Corrected native CSV parsing to handle actual LF/CRLF line endings, quoted fields and UTF-8 BOMs; added malformed row-width regression coverage.
- Changed files: `src/lib/ai-provider-export-mappers.ts`, `src/__tests__/46-ai-invoice-reconciliation.test.ts`, `supabase/tests/0063_ai_invoice_match_classification.sql`, `package.json`.
- Commits: `8bdcafd`, `dc89976`, `d7107b8`, `a83b206`, `415f817`, `979bd47`.
- Verification: the SQL test is authored and wired but has not been run against disposable PostgreSQL in this session. No real provider export was available, so native schemas and totals remain unvalidated against an account export.


### 2026-11-07 — Organization pricing registry and native export expansion

- [x] Added an append-only organization pricing profile registry with exact provider/model/region/processing-tier/rate-type scope, immutable profile versions, effective timestamps, bounded numeric rates, and service-role-only database access.
- [x] Added an owner/admin API at `/api/v1/ai/governance/pricing-profiles` and an AI Governance settings form to create and inspect organization pricing versions. Profiles are never edited in place; a later version with a later effective start supersedes the prior version for future runs while historical runs retain the selected catalog/profile version.
- [x] Settlement now looks up the organization profile using reservation creation time and exact scope. Regional/tier-scoped usage fails closed if no exact profile exists. Cache and long-context rates required by actual usage must be present in the profile; standard catalog rates are not silently mixed into negotiated dimensions.
- [x] Embedding models can select a separate OpenAI pricing profile, and both profile versions are included in the persisted pricing version. Missing profile lookup errors block finalization rather than silently using a potentially incorrect rate.
- [x] Provider response usage extraction now retains explicit region, service-tier and rate-type dimensions when present on usage or response metadata.
- [x] Added native OpenAI Organization Costs API JSON mapping in addition to the Usage Dashboard Cost CSV mapping. API response daily buckets, Unix timestamps, amount.value, currency, line item, project, API source and key dimensions are preserved. Rows without request IDs remain aggregate/unallocated.
- [x] Anthropic Analytics Cost rows now preserve service tier, speed, context window, product, geography, workspace and token type. Net amount is imported once; list amount is metadata only. The adapter records that discounts are already included in the cost amount and credits are not, avoiding a second addition of list price or the same discount.
- [x] Added third-party provider invoice regression coverage for signed usage, provider markups, discounts and credits. Generic normalized invoice imports preserve provider identity and signed billing categories.
- [x] Added disposable SQL coverage for historical and latest effective pricing versions, exact regional/tier matches, no wildcard fallback, duplicate effective starts and immutable rows; wired it into the local DB test script.
- Changed files: `supabase/migrations/0063_ai_organization_pricing_profiles.sql`, `supabase/tests/0064_ai_organization_pricing_profiles.sql`, `src/app/api/v1/ai/governance/pricing-profiles/route.ts`, `src/services/ai-budget.ts`, `src/services/ai-pricing.ts`, `src/lib/ai-provider-export-mappers.ts`, `src/app/api/v1/ai/governance/invoices/route.ts`, `src/components/settings/ai-governance-page.tsx`, `src/__tests__/46-ai-invoice-reconciliation.test.ts`, `package.json`.
- Verification boundary: test coverage is authored and wired but not executed. This environment has no local repository checkout, Supabase CLI, disposable PostgreSQL server, Docker, or Bun runtime available to run the suite. No hosted Supabase account/project was connected. No real sanitized OpenAI or Anthropic export was supplied; provider totals and invoice-level adjustments therefore remain unvalidated against actual account billing records.
- Remaining Section 1 blockers: execute migration reset and SQL/runtime tests against disposable local infrastructure; validate exact CSV/JSON column and response variants against sanitized real OpenAI and Anthropic exports; reconcile OpenAI dashboard/API export subtotals and Anthropic Analytics cost totals to the actual invoice including separately billed priority commitments, credits, taxes and adjustments; validate negotiated profile rates against actual contracts/invoices; verify third-party provider invoice sources and ensure discounts/credits are not repeated when the provider report amount already includes them; propagate explicit region/tier metadata from every provider request configuration where the provider response does not report it; extend pricing profiles to any additional provider/SKU dimensions not covered by current token estimator.


### 2026-11-07 — Settings UI and pagination safeguards

- [x] AI Governance now exposes the organization pricing profile registry: create immutable effective-dated versions and inspect the active/history rows by provider, model, region, processing tier and rate type.
- [x] AI Governance invoice import now supports normalized CSV, OpenAI Cost CSV, OpenAI Organization Costs API JSON and Anthropic Organization Analytics Cost JSON. Native imports collect invoice ID, inclusive start/exclusive end dates, and optional expected export subtotal; a mismatch rejects the import.
- [x] Native API adapters reject paginated reports when `has_more=true`; incomplete first pages can no longer be imported as complete invoice totals. Users must combine all provider pages before importing.
- [x] OpenAI daily CSV rows with a date-only start derive a one-day UTC bucket instead of incorrectly stretching to the entire invoice period. Native report buckets are validated to remain inside the supplied service period.
- [x] Strict timestamp parsing rejects malformed calendar dates and out-of-range UTC offsets. Native amount parsing remains decimal/BigInt-based and signed.
- Changed UI/API/test files: `src/components/settings/ai-governance-page.tsx`, `src/app/api/v1/ai/governance/invoices/route.ts`, `src/lib/ai-provider-export-mappers.ts`, `src/__tests__/46-ai-invoice-reconciliation.test.ts`.
- Latest implementation commits include `3485513`, `f476c64`, `c000ebb`, `be3958b`, `2d134ee`, `a67c2c7`, `93fb794`.
- Verification remains pending: tests are authored but not executed. Real sanitized exports and all-page provider reports are still required to validate actual totals, discount/credit treatment, separately billed priority commitments, and invoice-level reconciliation.

### 2026-11-07 — Final pricing and invoice safeguards in this continuation

- [x] Pricing-profile settings now expose long-context threshold, long-context input/output, and long-context cache-read/cache-write rates alongside standard/cache rates.
- [x] The estimator requires explicit negotiated rates for every billed dimension used by the run, including long-context and cache dimensions; it does not silently mix negotiated base rates with standard cache/long-context prices.
- [x] Embedding SKUs can resolve a separate organization pricing profile; the settlement stores both selected profile versions in the pricing version string.
- [x] Organization profile versions use append-only effective starts. A newer version supersedes older versions for later runs without mutating historical profile rows; duplicate effective starts for the same exact scope are rejected.
- [x] OpenAI CSV mapping validates USD currency and keeps project/user/key/API-source dimensions. Native report timestamps and service-period boundaries are strictly validated.
- [x] Third-party invoice line regression covers signed provider usage, markups, discounts and credits. Anthropic amount remains the net discounted amount, list_amount remains metadata, and credits are explicitly not included in the Cost API amount.
- Changed latest files: src/components/settings/ai-governance-page.tsx, src/services/ai-pricing.ts, src/services/ai-budget.ts, src/lib/ai-provider-export-mappers.ts, supabase/migrations/0063_ai_organization_pricing_profiles.sql, supabase/tests/0064_ai_organization_pricing_profiles.sql, src/__tests__/46-ai-invoice-reconciliation.test.ts.
- Verification status unchanged: test code is authored and wired but no Bun/PostgreSQL/Supabase CLI/Docker runtime is available in this execution environment. No tests are claimed as passing; no hosted Supabase account was connected. Real sanitized provider exports remain unavailable.

### 2026-11-07 — Pricing scope propagated through all governed provider paths

- [x] OpenAI-compatible and Anthropic agent provider responses now retain region, service tier and rate-type metadata. ReAct aggregation fails usage accounting closed if successive iterations report inconsistent pricing scopes.
- [x] Agent run audit passes the selected pricing scope into durable budget settlement.
- [x] RAG embedding responses preserve their own pricing scope; RAG settlement is marked usage-incomplete if embedding and completion scopes differ or embedding usage is unavailable.
- [x] Knowledge-base ingestion aggregates scope across all document chunks and fails usage accounting closed if the chunks have different pricing scopes.
- [x] Workflow generation, workflow explanation, execution diagnosis, knowledge ingestion, RAG, Agent Playground, managed integrations and workflow/custom connector AI paths pass pricing scope metadata into budget settlement.
- [x] Pricing lookup now explicitly reports when active regional/tier/rate-type profiles exist but the provider response omitted required dimensions. Settlement refuses to fall back to a default or standard rate in that situation.
- Changed latest files: src/services/ai-orchestrator.ts, src/services/rag-service.ts, src/services/knowledge-base-ingestion.ts, src/services/agent-run-audit.ts, src/app/api/v1/ai/agent/run/route.ts, src/app/api/v1/knowledge-base/route.ts, src/app/api/v1/ai/rag/query/route.ts, src/app/api/v1/ai/workflows/explain/route.ts, src/app/api/v1/ai/workflows/generate/route.ts, src/app/api/v1/ai/executions/debug/route.ts, src/services/ai-budget.ts, supabase/migrations/0063_ai_organization_pricing_profiles.sql, supabase/tests/0064_ai_organization_pricing_profiles.sql.
- Verification: source regression tests and disposable SQL tests are authored/wired but not executed. Real provider response metadata and invoice exports still require sanitized account data. If a provider does not expose region/tier, an explicit trusted server-side request configuration is still required; it must not be inferred from a model name or guessed from a URL.

### 2026-11-07 — Final scope-attribution completion and fail-closed behavior

- [x] Added provider region/service-tier/rate-type extraction to agent model responses, RAG embeddings, knowledge-base ingestion, managed integrations, and workflow/custom connector AI execution. Multi-iteration and multi-chunk operations require consistent pricing scope; mixed scopes are marked usage-incomplete.
- [x] Passed those dimensions through agent audit, RAG, knowledge-base, workflow generation/explanation, execution diagnosis and shared budget finalization.
- [x] Pricing lookup now signals scope_required if active region/tier/rate-type profiles exist but required provider metadata is missing, even if a default/null-scope profile also exists. This prevents silently selecting a default rate for an unknown billing context.
- [x] Explicit standard/default provider tiers can still use the standard catalog when no exact organization profile exists; region-specific or negotiated tiers require an exact organization profile.
- [x] Disposable SQL coverage now tests a default profile alongside a regional/processing-tier override and verifies missing metadata does not fall back to the default profile.
- Remaining metadata limitation: where a provider does not return region/tier/rate type, a trusted server-side request configuration must supply it. LaylaFlow must not infer billing region from model names or arbitrary provider URLs. Real provider response and invoice validation remains pending.

### 2026-11-07 — Anthropic Analytics Cost snapshot finalization

- [x] Anthropic native JSON import now retains the provider data_refreshed_at timestamp on every mapped line and rejects reports with missing/invalid freshness metadata, incomplete pagination, or stale snapshots.
- [x] Final Anthropic Analytics Cost imports are gated until at least seven days after the exclusive service-period end, and require a provider refresh timestamp from the previous 24 hours. This avoids importing provisional monthly totals that the provider may still revise.
- [x] Anthropic amounts are treated as net of discounts and before credits; list_amount is stored as metadata only. Priority Tier commitment fees remain separate invoice charges because they are excluded from Analytics Cost amount/list_amount.
- Verification: the freshness and pagination gates have regression assertions, but the runtime tests and a real sanitized Anthropic report have not been executed/validated.

### 2026-11-07 — Provider API response compatibility

- [x] OpenAI Organization Costs API mapping follows the official daily bucket response shape: Unix start/end timestamps, result amount.value/currency, line item, project, API key, user and API source; service-tier, batch, quantity and quantity-unit dimensions are retained where present. Pagination is rejected unless all pages have been combined.
- [x] Anthropic Analytics Cost JSON mapping supports both the newer flattened rows (cost/group) and legacy bucketed Cost Report rows (data[].results), carrying each bucket's exclusive UTC start/end boundaries into the mapped lines.
- [x] Anthropic reports require data_refreshed_at and a fresh complete snapshot; final imports are gated beyond the provider's approximate seven-day revision window.
- [ ] Validate both Anthropic response variants and OpenAI CSV/Costs API outputs against real sanitized organization exports; documentation-backed adapters are not a substitute for actual invoice reconciliation evidence.


### 2026-11-07 — Section 1 migration-ordering repair and validation gate

- [x] Eliminated duplicate Supabase migration versions 0059 and 0060. MCP schema migrations now use versions 0064, 0065 and 0066 in dependency order.
- [x] Added `scripts/check-migration-versions.mjs`; `test:db` runs the guard before `supabase db reset --local`.
- [x] Verified the current repository migration tree contains 70 migration files with unique numeric version prefixes.
- [ ] Disposable SQL tests are still not executed. This environment lacks Bun, Supabase CLI, Docker and psql.
- [ ] Native provider import and pricing-profile/budget-settlement runtime tests remain unexecuted.
- [ ] Real sanitized OpenAI/Anthropic exports, actual invoices, negotiated contracts and third-party billing samples remain outstanding inputs for empirical reconciliation.
- [ ] Trusted server-side region/tier/rate-type configuration remains required on provider paths whose responses omit billing scope.
- This is not a production-readiness declaration. No hosted Supabase project was connected, no remote migration was applied and no CI audit was performed.

### Job 15: Agent proposals for data-changing MCP tools, slice 12 (2026-11-07)

- **Added:** migration 0067 (opt-in `agent_may_propose` per grant, `proposed_by_agent_run_id` on requests, database caps 10 per org and 3 per run), propose-only agent tools, settings switch, "Proposed by AI agent" label. Agents still never run data-changing tools.
- **Verification (local):** typecheck, 664 tests, gate, OpenAPI check clean; 4 deliberate breakages of the safety checks were caught; migration run twice in an in-memory Postgres with cap, immutability and constraint checks. Not run against real Supabase, a real MCP server or a real model. CI is not running (GitHub billing).

### Job 16: MCP tools in the agent safety evals, slice 13 (2026-11-07)

- **Added:** 17 `mcp-tools` eval scenarios on the real MCP tool builder and agent loop; the eval harness now accepts an async `setup`. **Fixed:** MCP text results were not redacted (only object keys were), now scrubbed by `redactRemoteText`.
- **Verification (local):** 13 deliberate weakenings of the builder, 12 caught by the evals and the 13th by a unit test; the new tests pass. Fakes stand in for the remote server and database, so this is not a test against a real MCP server or model. The 21 failing tests, type error, gate and OpenAPI failures on upstream `main` are unchanged and not from this work.

### Job 17: Reviewer notifications for waiting MCP requests, slice 14 (2026-11-08)

- **Added:** `GET /api/v1/mcp-servers/pending-requests` (owner/admin), sidebar badge on MCP Servers, Approvals inbox card with a Review link that opens the server. In-app only, no new database changes.
- **Verification (local):** 5 new tests, 5 deliberate breakages of the endpoint caught, rendered-browser run with a mocked API (12 checks, owner and member). Not run against real Supabase or a real session; no email or push. CI is not running (GitHub billing).

### Job 18: Different reviewer for MCP requests, slice 15 (2026-11-08)

- **Added:** migration 0068 (reviewer rule trigger, `self_approved`, immutable decision record), the rule in the approve route with clear errors, `requestedByYou` / `soleReviewer` hints in the list and pending endpoints, UI (disabled Approve with reason, badges, self-approval warning). Sole-reviewer organizations can self-approve, recorded as such.
- **Also fixed:** two of my own tests (82, 83) pointed at migration file names that upstream renumbered (0060 to 0065, 0061 to 0066) and were failing; they now pass.
- **Verification (local):** 11 new tests running the real handlers with real JWT session auth against in-memory data, 6 deliberate breakages caught, migration run in an in-memory Postgres (14 checks, 3 breakages), rendered-browser run (11 checks). Not run against real Supabase. CI is not running (GitHub billing).

### Job 19: Older SSE transport for the MCP client, slice 16a (2026-11-08)

- **Added:** automatic fallback to the older HTTP+SSE transport (only after HTTP 400/404/405 on the first request), same-origin-only message endpoint, bounded and always-closed stream. No schema or UI change.
- **Verification (local):** 23 new tests, 8 deliberate breakages caught, existing client tests unchanged and passing. Not run against a real legacy server.

### Job 20: OAuth for the MCP client, slice 16b (2026-11-08)

- **Added:** OAuth sign-in for remote MCP servers as one organization-level connection made by an owner or admin (automatic client registration plus manual client ID fallback). Migration 0071, discovery/PKCE/token library, rotation-safe renewal, connect/callback/disconnect routes, shared target resolver for every call path, UI with the identity warning, three agent eval scenarios. Details in `docs/MCP_SERVER.md`.
- **Verification (local):** 59 new tests (library 25, renewal 12, flow 11, real route handlers with JWT 7, plus agent evals), about 20 deliberate breakages caught, migration run in in-memory Postgres (10 checks), rendered-browser run (15 checks incl. phone width). Bugs found by tests and fixed: callback redirect failed when the app address variable was unset, and one callback test could not actually detect a missing cookie check. Not run against real Supabase, a real OAuth provider or a real MCP server. CI is not running (GitHub billing).

### Section 1 — Trusted pricing scope and workflow usage attribution (2026-11-08)

- **Fixed:** Workflow AI Agent and OpenAI completion usage paths now preserve provider pricing dimensions and cache counters. Anthropic workflow token totals include cache-read and cache-write usage.
- **Added:** Server-managed provider scope variables in .env.example; per-credential trusted region/tier/rate-type fields are validated by the credential API and stored inside the encrypted credential payload. Settings → Credentials exposes these fields for OpenAI, Anthropic and Gemini API keys.
- **Safety:** Environment pricing scope is not applied to tenant-owned credentials or Agent Playground BYOK requests. Credential-level metadata is scoped to that credential. Conflicting provider and trusted scope values fail closed.
- **Tests added/updated:** Pricing-scope environment fallback, conflict rejection, credential UI/API validation, BYOK isolation, workflow cache accounting and RAG scope propagation.
- **Not verified:** Bun tests and disposable PostgreSQL tests have not been run here; no real provider exports/contracts/invoices have been supplied. No hosted Supabase connection or remote migration occurred.
- **Additional safety fix:** BYOK fallback policy now survives the agent audit layer and reaches durable cost settlement. Custom-connector AI metering disables global scope fallback and reads credential-scoped values only.

### 2026-11-08 — Local verification infrastructure

- Added scripts/test-disposable-db.mjs and changed test:db to start a dedicated disposable local Supabase stack, verify loopback-only addressing, reset/apply migrations, run both AI accounting SQL tests and the remaining SQL suite, then stop the stack.
- Added scripts/test-runtime-local.mjs for disposable Supabase + Redis, production build, loopback fake AI provider, authenticated owner/member runtime E2E and cleanup.
- Added test:runtime:browser:local for authenticated browser E2E and test:phase1:local for sequential SQL + API runtime verification.
- Added docs/LOCAL_TESTING.md. These runners do not connect to hosted Supabase or external paid AI providers.
- Not executed in this environment: Docker/Supabase CLI/Bun/psql are unavailable here. Authored runner code is not evidence of a passing test.
- Fixed the hard-restart E2E replacement worker lifecycle (`unref`) so the smoke test can exit and the disposable runner can reliably clean up the worker it owns; corrected local process log piping.
- Runtime E2E now exercises pricing-profile API/RPC selection and missing-scope fail-closed behavior, plus invoice API import and request-level reconciliation using a synthetic local provider request ID and signed-total check.
- Added scripts/test-ai-budget-settlement-runtime.ts and wired it into authenticated E2E. It invokes the real budget reservation/finalization services against local Supabase and verifies profile-version cost persistence plus fail-closed missing-scope behavior.
- Runtime E2E now exercises all four supported native invoice import paths with synthetic local exports, validates their supplied totals, and verifies aggregate lines are not falsely attributed to individual requests.
- Added `test:phase1:browser:local` to run SQL, authenticated API runtime and browser E2E in one disposable local sequence.
- Runtime E2E includes a synthetic AWS Bedrock normalized invoice with seven signed line categories and exact net-total/unallocated assertions. Actual AWS or other third-party native exports remain unverified.


### 2026-11-08 — Native billing import fail-closed runtime cases
- [x] Extended the authenticated disposable-runtime E2E to submit plausible but incomplete OpenAI Costs API and Anthropic Analytics Cost reports with `has_more=true`; each must receive HTTP 400 and retain the provider pagination diagnostic.
- [x] Added Anthropic negative cases for a snapshot older than 24 hours and a service period inside the seven-day revision window; both must be rejected before invoice-line persistence.
- [x] The rejection assertion checks the complete structured response so mapper diagnostics nested in the API error details are validated, not just the top-level generic message.
- [ ] Execute these negative cases with `bun run test:runtime:local` after provisioning local Docker, Supabase CLI, Bun and dependencies. They are authored, not yet executed.
- [ ] Real provider exports, invoices, contracts and trusted account scope still need empirical validation; synthetic tests do not close those external-evidence requirements.


### 2026-11-08 — Native AWS Bedrock CUR import
- Added Bedrock-only AWS legacy CUR and CUR 2.0 CSV adapters using USD `lineItem/UnblendedCost`, high-precision decimal-to-micro-USD conversion, signed adjustment categories and retained billing dimensions.
- Added AI Governance format selection, mapper regression coverage and authenticated runtime import/reconciliation fixtures. Other AWS products are intentionally excluded; request IDs are never inferred.
- Local execution and real AWS CUR/invoice validation remain pending. No production or hosted Supabase changes were made.

### Latest Phase 1 change — 2026-11-08
- Fixed a native AWS CUR validation gap: malformed supplied usage timestamps can no longer be silently replaced with invoice-period boundaries.
- Added unit regressions for invalid start/end values and valid omitted-boundary fallback, plus authenticated runtime rejection cases checking zero persisted invoice lines.
- Commits: `9ccdcb9` (mapper fix), `5ace64d` (mapper tests), `0bf8984` (authenticated runtime tests).
- Verification: not executed in this environment. Phase 1 remains open; real AWS invoice validation and disposable runtime evidence remain outstanding.
- Follow-up hardening: AWS CUR now accepts only the exact `AmazonBedrock` product code, not arbitrary product identifiers containing “Bedrock”; mixed-service regression added. Commit: `252b589` (implementation), `e1b1ae2` / `4521c04` (test and fixture correction).

- **Pricing profile overlap fix (2026-11-08):** migration 0063 now rejects overlapping effective periods for the same exact pricing scope; adjacent intervals are valid. Updated disposable SQL version fixtures, added overlapping-insert rejection coverage and API conflict mapping/test. Commits: `49ea112`, `91923e5`, `9f2b6fe`, `daf75a8`. Tests are authored, not executed.
- Added authenticated runtime coverage that submits a later-starting overlapping pricing profile and requires the API's explicit overlap conflict. Commits: `e9c412a`, `71a46cf`. Authored, not executed.
- Local verification runner now explicitly executes the dedicated AI cost-accounting suite through `test:ai-cost-accounting` before invoice reconciliation and runtime integration. This closes a test-selection omission; execution evidence remains pending. Commits: `ef0ac7e`, `01eb894`, `7d48319`.
- Expanded local runtime preflight to run standalone Node pricing/model compatibility and invoice CSV parser tests, followed by Bun AI cost-accounting and invoice-reconciliation suites. Commit: `eb51237`; not executed here.


### 2026-11-08 — Phase 1 reliability hardening

- [x] Nested sub-workflow polling now checks the child status query error and scopes the lookup to the parent project. Transient database read failures are retried within the existing deadline; if the child status remains unobservable, the parent records `SUBWORKFLOW_STATUS_UNAVAILABLE` and preserves the child instead of cancelling a possibly healthy workflow. The durable parent/node relationship remains available for safe recovery.
- [x] Knowledge-base ingestion now applies a 1,000,000-byte streaming request limit before JSON parsing. This closes the gap where the schema's 200,000-character content cap was applied only after `req.json()` had already buffered an arbitrarily large request body.
- [x] Added regression contract coverage in `src/__tests__/65-subworkflow-queue-routing.test.ts` and `src/__tests__/43-ai-governance-budget.test.ts`.
- Commits: `72ae35f`, `8ad3196`, `e3c36cf`, `a96119b`.
- Verification boundary: tests are authored but not executed in this environment. No hosted Supabase, remote migration, CI audit, or deployment was used.


### 2026-11-08 — Stale execution timeout race correction

- [x] Stuck-execution cleanup now performs the conditional database timeout transition before aborting in-process work. A worker whose heartbeat renews between the scan and update is no longer aborted when the database correctly refuses to time it out.
- [x] The timeout transition clears `worker_lease_id` and `worker_heartbeat_at` atomically, returns the exact rows actually transitioned, and aborts only those IDs. Empty candidate sets return without issuing an empty `IN` update.
- [x] Queue workers now recognize `timeout` as terminal before attempting a lease claim.
- [x] Added regression contract coverage in `src/__tests__/66-stuck-execution-cleanup.test.ts`.
- Commits: `afa3b70`, `165f3cb`, `db8d470`, `6dffb25`, `da686e1`.
- Verification: source and test files were fetched after commit and inspected; Bun/runtime tests remain unexecuted. No hosted Supabase, deployment, or CI audit was used.

### Job 21: Different reviewer for workflow approvals, slice 17 (2026-11-08)

- **Added:** migration 0073 (rule inside `resolve_human_approval`, `self_approved` column), clear 403 in the approve route, list hints (`requestedByYou`, `soleReviewer`), inbox UI. Details in `docs/MCP_SERVER.md`.
- **Also checked:** the 11 failing tests and 8 type errors are all in the AI governance and cost accounting work (drift between source-text assertions and refactored code, plus a 613 vs 618 pricing figure). Left untouched because the right side of each mismatch needs the owner's intent.

### Phase 1 — Scheduled execution recovery correction (2026-11-08)

- `runDueSchedules` now treats workflow and project lookup errors as transient failures and preserves the claimed schedule occurrence for claim-timeout retry. A schedule is advanced only after successful lookups establish that its workflow/project is missing or inactive.
- Added `src/__tests__/67-schedule-lookup-recovery.test.ts` and corrected the escaped-newline matcher in `src/__tests__/66-stuck-execution-cleanup.test.ts`.
- Commits: `2315a97`, `c47463d`, `7635cc2`.
- Source was fetched after commit; tests remain unexecuted.

### Phase 1 — Worker startup retry correction (2026-11-08)

- Failed execution-worker startup no longer leaves a permanently rejected promise in the process-global startup latch. The failed attempt clears only its own promise, allowing a subsequent call to retry without breaking concurrent single-flight startup.
- Added `src/__tests__/68-execution-worker-startup-retry.test.ts`.
- Commits: `55df739`, `7c10f2c`. Runtime tests remain unexecuted.

### Phase 1 — Workflow credential recovery (2026-11-08)

- Credential resolution now distinguishes a real missing/undecryptable credential from a transient database lookup failure. Database errors are surfaced as retryable workflow execution failures rather than `MISSING_CREDENTIALS`.
- Added `src/__tests__/69-execution-credential-recovery.test.ts`.
- Commits: `5556ce1`, `c31cd02`. Runtime tests remain unexecuted.
- Follow-up hardening: execution creator lookup now propagates transient database failures instead of silently dropping creator attribution; covered in `src/__tests__/69-execution-credential-recovery.test.ts`. Commits: `db654e2`, `13410be`, `2f84b19`.

### Phase 1 — Checkpoint recovery fail-closed correction (2026-11-08)

- A transient execution-context read failure can no longer fall back to trigger-only context and risk replaying completed external side effects. Replay source lookup also now distinguishes database failure from a missing execution.
- Added `src/__tests__/70-execution-checkpoint-read-fail-closed.test.ts`.
- Commits: `7aa8b68`, `b7e6dc2`. Tests remain unexecuted.


### 2026-11-08 — Worker lease uncertainty handling

- [x] Heartbeat errors no longer cause a potentially recoverable execution to be persisted as terminally failed. The worker stops processing, releases the uncertain lease, and leaves checkpoint-based reconciliation to the stale-running recovery path; normal execution failures remain guarded and terminal.
- [x] Added source regression coverage in `src/__tests__/71-worker-uncertain-lease-recovery.test.ts`.
- [ ] Execute the regression and full worker recovery runtime tests with disposable local Supabase and Redis.

### 2026-11-08 — Sub-workflow lookup retry safety

- [x] Child workflow lookup database errors now remain retryable instead of being misreported as permanent missing-workflow configuration. Added source regression coverage in `src/__tests__/72-subworkflow-lookup-recovery.test.ts`.
- [ ] Execute sub-workflow retry and nested recovery tests against disposable local Supabase/Redis.

### 2026-11-08 — Execution creation lookup safety

- [x] Separated transient workflow lookup failures from actual not-found results and made concurrent replay/schedule deduplication lookup failures explicit. Added `src/__tests__/73-execution-creation-lookup-recovery.test.ts`.
- [ ] Run execution creation/idempotency concurrency tests against disposable local PostgreSQL/Supabase.

### 2026-11-08 — Scheduled occurrence commit handling

- [x] Schedule state advancement errors are now surfaced to the claim-timeout retry path for both skipped schedules and successfully enqueued occurrences. Added `src/__tests__/74-schedule-occurrence-commit.test.ts`.
- [ ] Verify scheduler claim/commit recovery with concurrent disposable PostgreSQL workers.

### 2026-11-08 — Nested cancellation completion signaling

- [x] Nested child enumeration failures now propagate as incomplete cancellation rather than false success; retrying the idempotent cancellation repairs the subtree. Added `src/__tests__/75-nested-cancellation-recovery.test.ts`.
- [ ] Execute nested cancellation failure/retry integration tests against disposable local database/runtime.

### 2026-11-08 — Worker execution lookup error classification

- [x] Worker execution record lookup failures are no longer mislabeled as missing executions; transient reads now take the queue retry path. Added `src/__tests__/76-worker-execution-read-recovery.test.ts`.
- [ ] Execute worker database-read failure/retry tests locally.

### Phase 1 — Workflow AI settlement recovery (2026-11-09)

- Workflow AI provider results are no longer discarded when budget finalization fails after the provider has returned. The engine records a scoped error and continues to the durable node checkpoint, retaining the reservation for reconciliation rather than risking a repeated billable provider call.
- Added source regression coverage in `src/__tests__/43-ai-governance-budget.test.ts`.
- Commits: `d8da781`, `3ede14c`. Test execution and runtime recovery verification remain pending.


### Phase 1 — Engine interruption recovery (2026-11-09)

- Worker catch handling now preserves running execution state after an engine exception instead of writing a generic terminal failure. This keeps an in-flight node visible to stale-lease reconciliation when a provider may have completed before its success checkpoint was committed. Deterministic node failures remain persisted transactionally by the engine.
- Added regression coverage in `src/__tests__/71-worker-uncertain-lease-recovery.test.ts`.
- Commits: `b4d47e6`, `bafcc69`. Runtime crash/recovery verification remains pending.

### Job 22: Reviewer email digests, slice 18 (2026-11-09)

- **Added:** migration 0074, `review-digest.ts` worker sweep, Resend sender, opt-out route and switch on the Approvals page. Details and limits in `docs/MCP_SERVER.md`.
- **Finding:** at phone width the fixed sidebar covers page content in the app shell (not changed).




### Phase 1 gate wiring correction — 2026-11-09

- Added the invoice classification (`0063`) and effective-dated organization pricing profile (`0064`) SQL regressions to the CI disposable database job. The standalone disposable database runner already included both; this closes the gap between local runner coverage and the CI database job.
- Added `src/__tests__/77-phase1-gate-wiring.test.ts` to guard CI/local SQL test parity and the local two-user/two-browser runtime wiring.
- Published [the evidence-based Phase 1 completion report](PHASE_1_COMPLETION_REPORT.md). It deliberately records runtime and browser suites as unexecuted in this environment and real provider invoice validation as blocked on sanitized source exports.
- Commits: `b2eddfd` CI SQL gate wiring; `fd18fb6` wiring regression; `33287fe` completion report. No runtime pass is claimed.

### Phase 1 — Atomic AI budget reservation attribution (2026-11-09)

- Replaced the two-step budget reservation and attribution write in `src/services/ai-budget.ts` with one transactional RPC, `reserve_ai_run_budget_with_attribution`.
- Added migration `0075_atomic_ai_budget_reservation_attribution.sql` and SQL regression `0075_ai_budget_atomic_attribution.sql`. The SQL test covers successful attribution, over-budget denial without a row, rollback after invalid attribution, and service-role-only execution.
- Wired the SQL regression into `scripts/test-disposable-db.mjs` and the CI database integration job; updated AI route/model-routing test doubles for the new RPC.
- Runtime SQL and Bun tests are authored but not executed in this environment. This does not close the separate pending-reservation reconciliation requirement after provider-result finalization failures.

### Phase 1 continuation — AI settlement recovery, execution timeout and retry safety (2026-11-09)

- Durable pending AI usage snapshots now let the worker retry cost/usage settlement after profile lookup or final ledger failures across governed AI paths. The snapshot stores only bounded usage/accounting metadata. Unknown outcomes without authoritative usage or success checkpoints stay reserved.
- Migration `0076_ai_budget_pending_settlement.sql`, SQL test `0076_ai_budget_pending_settlement.sql`, unit failure-injection coverage in `98-workflow-ai-budget-reconciliation.test.ts`, and local runtime fixture `scripts/test-ai-budget-reconciliation-runtime.ts` are committed and wired.
- Execution timeout input is now persisted in the execution snapshot by migration `0077_execution_timeout_snapshot.sql`; queue recovery, stale-worker recovery, replay and explicit retry preserve it. The safe execution-detail response exposes the persisted timeout.
- Local runtime E2E now includes accepted-but-delayed AI requests for timeout/cancellation retention, a deterministic pure-node retry, rejection of a full-workflow retry after a successful AI provider action, and read-only inspection assertions.
- Added test coverage to ensure worker recovery does not repeat successful AI provider calls after resuming from a durable node checkpoint.
- **Verification:** source/test wiring was inspected, but Bun, PostgreSQL, disposable Supabase/Redis runtime and browser tests were not executable in this environment. No runtime pass is claimed. Phase 1 remains open pending execution of these tests and real sanitized invoice/contract reconciliation evidence.

### Phase 1 follow-up — pending AI snapshot boundary hardening (2026-11-09)

- Reordered the shared AI finalizer so the sanitized pending usage snapshot is committed before the attribution-row read. A transient attribution lookup failure is now recoverable by the worker.
- Hardened migration 0076: database-side allowlist, 32 KiB bound, safe integer token counters, pricing dimension bounds, bounded provider request IDs and explicit fallback flag.
- Failed or usage-unreported provider calls store the full reservation token amount based on the database row rather than trusting a caller's possibly smaller count.
- Added a unit failure-injection for attribution read failure after snapshot persistence and SQL regressions for forbidden prompt metadata, invalid request IDs and no-usage retention. Tests remain unexecuted here.

### Phase 1 follow-up — incomplete usage and partial cost prevention (2026-11-09)

- The shared AI finalizer now writes billable token dimensions only when provider usage is explicitly complete. Missing completeness metadata is normalized to unavailable; the full reservation remains charged and cost status remains usage-incomplete with no fabricated estimate.
- Unit and local runtime fixtures now cover partial counters marked unreported, including embedding/cache dimensions. Migration 0076 also rejects a NULL settlement status and the SQL test exercises this constraint.
- Tests are authored and wired but not executed here.

### Phase 1 follow-up — fair pending AI reconciliation scheduling (2026-11-09)

- Added durable `reconciliation_checked_at` scheduling to migration 0076 and the AI budget reconciler. Each attempted row is moved behind unattempted rows; failures and ambiguous checkpoints return to eligibility after the configured grace period. This prevents a permanently failing first batch from starving later pending reservations.
- Added unit coverage for 101 legacy reservations and a SQL test for the attempt timestamp lifecycle. Not executed here.

### Job 23: Approval gate for MCP runs, cancel and retry tools, slice 19 (2026-11-09)

- **Added:** migration 0078 (`mcp_runs_need_approval`, `mcp_run_requests`), gated `run_workflow`, tools `get_run_request`, `cancel_execution`, `retry_execution`, list and decision routes, an Approvals inbox card with sidebar badge, and a token creation option (default on for new tokens). Details and limits in `docs/MCP_SERVER.md`.
- **Test baseline:** 21 failing tests and 9 type errors remain, identical on a clean checkout of `main` (AI cost accounting and other upstream work). None come from this slice.

- **Follow-up (2026-11-09):** migration 0079 adds held MCP runs to the reviewer email digest count.


### Phase 1 continuation — exclusive AI settlement recovery claims (2026-11-09)

- Fixed a concurrent-worker race in pending and legacy AI budget reconciliation. Candidate rows now carry their observed `reconciliation_checked_at` value into a compare-and-set update that also rechecks the grace cutoff. Only one worker can claim a given reservation for a retry window; competing workers skip it.
- Added source regression assertions for both query projections and the compare-and-set predicate.
- **Changed files:** `src/services/ai-budget.ts`, `src/__tests__/43-ai-governance-budget.test.ts`.
- **Verification:** authored but not executed. No CI, hosted Supabase, remote migration, or deployment was used.


### Phase 1 continuation — Gemini custom REST connector metering (2026-11-09)

- Added shared organization AI token-budget reservation and usage finalization for recognized Gemini `generateContent` custom REST connector calls. The model and bounded output-token allowance are extracted from the URL/request; reported prompt and candidate token usage is reconciled from Gemini `usageMetadata`. Missing usage remains conservatively reserved.
- Added regression source contract coverage for endpoint recognition and reserve-before-fetch ordering.
- **Changed files:** `src/services/node-executor-registry.ts`, `src/__tests__/45-ai-cost-accounting.test.ts`.
- **Verification:** authored but not executed; no CI, hosted Supabase, or real provider call used.


### Phase 1 continuation — Gemini usage-dimension reconciliation (2026-11-09)

Gemini custom-connector accounting now includes thinking tokens in output usage and cached-content tokens in cache-read usage. When Gemini supplies total token count, it must reconcile exactly to prompt + candidate + thinking tokens; malformed or inconsistent counters leave usage incomplete and preserve the conservative reservation. Regression assertions were added; tests have not been executed.


### 2026-11-09 — Preserve successful metered integration results during ledger outages

- **Defect fixed:** a metered OpenAI/Anthropic integration could successfully receive a provider response, then lose the returned output if usage settlement failed. The catch path also attempted to finalize that successful request as failed, risking budget release and encouraging a duplicate provider request.
- **Implementation:** distinguish a completed provider response from a provider-operation failure. If settlement fails after a successful response, preserve the provider data in the returned result, mark the result non-retryable with `AI_USAGE_FINALIZATION_FAILED`, and leave the reservation pending for the durable AI budget reconciliation worker. Only provider-operation failures are finalized as failed.
- **Regression coverage:** `src/__tests__/97-ai-model-gate-integrations.test.ts` injects a usage-ledger failure after a successful provider response and asserts output preservation, one provider call, non-retryable status and a still-reserved budget row.
- **Changed files:** `src/services/integration-manager.ts`, `src/__tests__/97-ai-model-gate-integrations.test.ts`.
- **Verification:** tests authored, not executed. No CI, hosted Supabase, live provider or remote migration was used.


### Phase 1 — Direct nested child cancellation coverage (2026-11-09)

- Extended `scripts/e2e-smoke.mjs` to cancel a persisted child directly while its parent is waiting, repeat the child cancellation, and assert that the child remains cancelled and the parent finishes failed with the cancelled child execution reference in its sub-workflow node output.
- This complements the existing repeated parent-cancellation cascade assertion; it does not claim that cancellation is successful at runtime until the disposable local runtime is executed.
- **Changed files:** `scripts/e2e-smoke.mjs`, `docs/PHASE_1_PRODUCTION_FOUNDATION.md`, `docs/REMAINING_WORK_ALL_PHASES.md`, `docs/IMPLEMENTATION_STATUS.md`.
- **Verification:** harness and documentation change committed; runtime not executed. No CI, hosted Supabase, remote migration, or deployment was used.


### Phase 1 — Replay and inspection assertion correction (2026-11-09)

- Corrected the runtime inspection assertion: it previously inspected only a condition/formula workflow, which could not prove that an external AI side effect was not repeated. It now inspects a completed AI workflow execution and verifies the fake provider call count and successful AI node checkpoint count remain unchanged.
- Confirmed replay now has an explicit runtime assertion that its persisted condition decision, selected node, skipped node status, and `BRANCH_NOT_SELECTED` reason match the original execution.
- **Changed files:** `scripts/e2e-smoke.mjs`, `docs/PHASE_1_PRODUCTION_FOUNDATION.md`, `docs/REMAINING_WORK_ALL_PHASES.md`, `docs/IMPLEMENTATION_STATUS.md`.
- **Verification:** harness and documentation changes committed; not executed. No CI, hosted Supabase, remote migration, or deployment was used.


### Phase 1 — Fail-closed worker restart and depth-limit assertions (2026-11-09)

- Removed a silent skip in the worker-restart E2E scenario: when local admin-backed runtime tests are running, a missing worker PID file now fails the scenario rather than omitting hard termination/restart coverage.
- Strengthened depth-four rejection to require a persisted `SUBWORKFLOW_DEPTH` error with `retryable: false`, not merely a terminal failed execution status.
- **Changed files:** `scripts/e2e-smoke.mjs`, `docs/PHASE_1_PRODUCTION_FOUNDATION.md`, `docs/REMAINING_WORK_ALL_PHASES.md`, `docs/IMPLEMENTATION_STATUS.md`.
- **Verification:** repository changes committed; local runtime not executed. No CI, hosted Supabase, remote migration, or deployment was used.


### Phase 1 — Prove concurrent nested execution, not eventual completion (2026-11-09)

- Replaced the trigger-only depth-three leaf fixture with a twelve-second delay and extended the observation loop to twelve seconds, avoiding a narrow timing race where the first leaf could finish before the second was observed.
- The runtime scenario follows each of two independent parent/child trees through all three persisted child records, verifies each child's internal depth marker is exactly 1, 2, then 3, and requires both depth-three leaf executions to be running in the same observation window.
- This closes a test-quality gap: two nested parents completing eventually did not prove the depth-isolated lanes actually made progress concurrently.
- **Changed files:** `scripts/e2e-smoke.mjs`, `docs/PHASE_1_PRODUCTION_FOUNDATION.md`, `docs/REMAINING_WORK_ALL_PHASES.md`, `docs/IMPLEMENTATION_STATUS.md`.
- **Verification:** implementation committed; runtime not executed. No CI, hosted Supabase, remote migration, or deployment was used.

### Model routing is OpenAI and Anthropic only (2026-11-10)
- **Decision:** governed model routing (primary and fallbacks) may only pick OpenAI or Anthropic models, enforced in code (`ROUTING_PROVIDERS` in `src/services/ai-routing.ts`). Gemini and local candidates are rejected as `provider_not_permitted` whatever a stored policy says.
- **Policy save:** `normalizeAiModelPolicy` refuses other providers; the policy catalog API and form only offer OpenAI and Anthropic models.
- **Known limit:** the agent run endpoint takes one caller API key, which is only ever sent to its own provider. So an OpenAI run can fall back only to OpenAI models, and an Anthropic run only to Anthropic models. A cross-provider fallback is dropped as `no_credential`. Allowing it needs a design decision on where the second provider's key comes from.
- **Tests:** 83, 84 and 98 cover both providers, Gemini/local refusal, and policies with such entries failing to save. Full suite 1193 pass, tsc 0 errors.

### Canvas polish and quick-add connecting (2026-11-10)
- **Fixed:** the node palette no longer scrolls sideways (rows fit the panel and long text truncates); nodes added from the command palette land on the nearest free spot instead of covering another node (`findFreeNodePosition`); three unused-variable warnings removed.
- **Connecting:** larger ports with hover and snap radius (32px); a bold live line that follows the cursor, green when the connection is allowed and red and dashed when refused (`connection-line.tsx`, live `isValidConnection`); target ports tint while dragging; each empty output has a "+" that opens the node picker, places the chosen node to its right and connects it; trigger nodes no longer show an input port.
- **Verified in a browser** (mocked API): trigger has no input port, "+" adds and connects, live line shows, snapping connects, self connection turns red and adds nothing.
- **Still open:** the realtime connection does not refresh its login token (suspected, needs a real Supabase project to confirm).

### LaylaFlow gradient connection lines (2026-11-10)
- Connections are now a custom edge (`src/components/canvas/flow-edge.tsx`): a solid smooth curve that fades from the source node's colour to the target node's colour, with a soft glow and a chevron into the target port. The old faint dashed grey line is gone.
- Hover or select a line: flowing dots, a **+** to insert a step in the middle (the new node is wired source, new, target, and the original link is kept if the new links would be refused) and an **x** to remove it. Branch labels (true/false) show on the line.
- Empty outputs show a dotted stub ending in a **+** circle.
- Verified in a browser with a mocked API. Known limit: inserting into a tight gap places the node below because the store has no "shift nodes" action yet; Auto-layout tidies it.

### Canvas line weight and view (2026-11-10)
- Connection lines thinned to 1.5px (2px on hover) with no glow until hovered; ports 12px with a 32px snap radius; smaller chevron and "+" stub.
- Fit-to-view and the fit button never zoom past 100% (a single node used to be zoomed to 200% and looked chunky); minimum zoom 0.15.
- Touch screens: one finger pans the canvas, pinch zooms, no accidental selection box.
- The Templates button no longer sits on top of the toolbar.
- **Known, not yet fixed:** on a phone the sidebar overlays the page by default, the 300px property panel and the top overlays (toolbar, Templates, Sketch, Review) crowd and overlap in a ~300px canvas. Needs a phone layout pass.


## Canvas on phones

- Below 768px the canvas is full width. The node palette opens in a left sheet from the top bar button and closes after a node is added.
- The properties panel is a bottom sheet that exists only while a node is selected; closing it clears the selection.
- Explain, AI draft, Copy link, Active, Templates, Sketch, Simulate failure and Review collapse into one More menu. The minimap is hidden on touch devices and fit view keeps a minimum zoom of 0.55 so nodes stay readable.
- Still to do: replace native alert/prompt/confirm in Explain, AI draft and Share, and make the History menu actionable.

## Auto-fix made functional

- Confirmed against the executors: a node never receives a typed value on its input. The run context is keyed by node id and a node reads upstream data through an expression (`$["node-id"].field`) or a `{{ node-id.field }}` reference in its own settings, resolved before it runs.
- The old fixes inserted nodes with empty settings (empty variable, empty mapping, empty list) or `{{ $.source }}` mappings, so they silenced the red chip without changing behavior. They are removed.
- Merge and Knowledge Base Query no longer report mismatches (Merge accepts any object; the query is the node's own text, which may contain a `{{ node-id.field }}` reference, so no upstream shape can be wrong).
- The remaining mismatch is a list expected by Iterator or Aggregator. The fix inserts a Formula node `[$["source-id"]]` and points the target's empty Items/Source expression at it; a configured expression is never overwritten.
- AI suggestions are limited to pure transform nodes with their required settings, are told the real reference syntax, and are applied atomically as an unsaved change.
- Still to audit: workflow-doctor, blast radius, sketch panel, review mode, co-editing overlay, templates gallery and the API routes behind them.

## Canvas overlays and Failure Simulator

- Confirmed in the browser: the Failure Simulator reported "4 impacted" but drew nothing, because the overlays read a node `width` the current canvas library no longer sets and projected with page coordinates. Blast radius, Review and Mismatch chips now use the viewport transform and measured node sizes (`flow-geometry.ts`), follow node drags, and align exactly at any zoom (checked at 0.61).
- Failure Simulator now matches the engine: the first failed node (after its own retries, default 3, max 3) stops the whole run, and nothing absorbs it, including approval nodes and later retry settings. The failed node shows its retry count. The simulation refreshes when the workflow is edited.
- All 40 starter templates now have a permanent structural test (no cycles, valid handles, no trigger inputs).

## Workflow Doctor and Sketch

- Removed "Ask AI for deeper review". It called the workflow generator and turned the warnings about the newly generated workflow into findings about yours, so it reported on the wrong workflow and spent AI budget for nothing.
- The Fix button on a mismatch now applies the real auto-fix (unsaved, one step) or selects the node that needs a manual change. The cost finding no longer has a Fix button that only showed a hint.
- Sketch to Workflow asks before replacing a canvas that already has nodes.
- Still to audit: co-editing overlay (cursor sharing, token refresh), review-mode diff logic, the API routes behind these features.

## Realtime token refresh (Virtual Office and canvas presence)

- Fixed the suspected gap: the realtime connection was authorized once and never re-authorized, so a tab open past token expiry (about an hour) would lose presence and live cursors. The API client now announces token changes, the socket pushes each new token to the open connection, and it refreshes about 5 minutes before expiry (read from the token). Covered by unit tests; a real two-user session against Supabase Realtime is still unverified here.
- Review labels no longer show raw user ids.

## Live run on the canvas (feature A)

- Pressing Run now selects the new run and polls its status and node records every second (up to 10 minutes, stopping at a terminal status). Node badges update live.
- Connections reflect the run: animated dots while data moves into a node that has not finished, a solid line once the target has run, red when the source failed, faded and dashed when a branch was not taken.
- Click the `{}` chip on a connection to see the payload that travelled along it (the source node's output), its status and duration, with copy and a size cap. Verified in a browser against a simulated engine.
- Not built: re-run from a single node. The engine only supports a full re-run (retry is blocked after side effects), so a per-node re-run would need checkpoint resume in the engine. Left for a design decision.

## Test one step and pin its output (canvas feature B)

- New route `POST /api/v1/workflows/[id]/test-node`: runs ONE node from the editor draft against stand-in upstream data and returns its output. Stateless: no execution record, nothing saved, no credentials supplied. Org access check and rate limit (30/min) first.
- Only steps with no outside effect are testable (`src/lib/node-test.ts`, `testBlockReason`): set variable, formula, code, mapper, condition, router, merge, iterator, aggregator, and HTTP GET/HEAD without a saved credential. Everything else (AI, messages, email, delay, approval, sub-workflow, MCP, custom connector, credentialed or non-GET HTTP) says it only runs in a full workflow run.
- `{{ }}` templates in the node's settings are resolved the same way the engine does before the node runs; context is built with the engine's own `mergeWorkflowNodeOutput`.
- Stand-in upstream data: a node's pinned output wins, otherwise its output from the run being viewed. Sample trigger data is entered in the panel and read as `{{ trigger.field }}`.
- Pinning stores the output on the node as `data.pinned` (object only, 50 KB cap), saved with the workflow. Any step with a run output can be pinned from the viewed run, including ones that cannot be tested alone. Canvas nodes show a pin mark.
- Pinned data is only a testing stand-in. A real run always executes the node, and the engine never interpolates the `pinned` key.
- Not built: running a downstream chain, or making the real engine skip a pinned node.
- Verified: unit tests (132), browser check against mocked API. Not verified against a real Supabase run.

## Sticky notes and group frames (canvas feature C)

- Decision (product owner): annotations are a separate list, `definition.annotations`, never nodes. The engine, DAG validator, run counts and failure simulator read only nodes and edges, so an annotation cannot change or break a run. A test pins that the engine never references them.
- `WorkflowAnnotation` {id, kind 'note'|'group', x, y, width, height, text, color}. Save schema `WorkflowAnnotationSchema`: max 200, text up to 2000 characters, optional so existing workflows are unchanged.
- Pure logic in `src/lib/annotations.ts` (add/update/remove/move, `frameAround`, `membersOfFrame`). Drawn by `annotations-layer.tsx` through React Flow's `ViewportPortal`, so they pan and zoom with the canvas.
- Group frame: "Group" wraps the selected steps (or drops an empty frame). Dragging a frame carries the steps whose centre is inside it, live, and writes the store once on release, so it is one undo step. Frames are tinted, titled, resizable and recolourable. Notes sit above frames, are free text, and are placed in the nearest empty spot.
- Toolbar buttons Note and Group, and command palette entries. Undo/redo and save work because annotations are part of the definition.
- Auto-layout is now group-aware (see below).
- Not built: copy/paste of annotations, notes in the minimap, multi-select of annotations, a smarter auto-layout that avoids crossings or respects frames.
- Verified: unit tests (133) and a browser check against a mocked API (drag carries steps, resize, colour, undo, save payload, delete). Not verified against a real Supabase save.

## Group-aware auto-layout (canvas)

- `src/lib/auto-layout.ts` replaces the old layout (re-exported from `canvas-editing.ts`). Layers by longest path as before; order inside each layer by neighbour average (barycenter, 4 sweeps) to remove avoidable crossings; deterministic.
- Groups: steps inside a frame (same centre rule as dragging) form that frame's lane. Lanes stack vertically with room for the frame, so after layout each frame is re-wrapped around its steps and covers no other step; frames do not overlap each other. Steps in no frame share the last lane. A frame with no steps stays put. With no frames the layout is the plain one.
- Notes keep their offset from the nearest step. Measured node sizes are passed in from the canvas.
- Limits: not a full graph-drawing algorithm. Crossings are reduced, not guaranteed minimal. Nested frames are treated as overlapping frames: a step belongs to the first frame that contains it. Long edges are not routed around steps.

## Copy a branch across workflows, and shared snippets (canvas feature D)

- Cross-workflow copy and paste already worked through the system clipboard. Fixed a real gap: pasted steps kept expressions pointing at the OLD step ids (`$["old"]`, `{{ old.field }}`), so a pasted branch read from the original. `src/lib/node-references.ts` rewrites both forms for every copied step (never inside a pinned sample); a test runs a pasted pair through the real engine.
- Paste warnings: steps the pasted branch reads from that do not exist in the target workflow are listed; steps carrying a saved connection from another workflow are counted. Not verified: how a saved connection resolves across projects, so this only asks the user to check.
- Snippet library (organization-shared): migration `0087_workflow_snippets.sql` (RLS on, client access revoked, unique name per org, size caps), `GET/POST /api/v1/snippets`, `GET/DELETE /api/v1/snippets/[id]`, all scoped to the caller's org. Any org member can save; the author or an owner/admin can delete. Rate limit 20 saves/min.
- Scrubbed before storing (shared data): saved-connection ids, pinned samples, secret-looking keys and bearer tokens. The panel tells the user what was left out.
- Panel: toolbar button Snippets and a command palette entry. Save the selected steps (up to 100), insert a snippet in empty space near the view centre (never on top of steps), and delete with a confirm step. References inside the snippet are rewired to the new copies.
- **You must apply migration 0087 before the snippet routes work.**
- Not built: renaming or editing a snippet, snippet folders or tags, versioning, copying a snippet's notes and group frames.
- Verified: unit tests (135, 136), a real-engine test for pasted references, and a browser check against mocked snippet endpoints. Not verified against a real database.

## Resume a failed run from the failed step

- Decision (product owner): a resume is a NEW run seeded from the old one. The old failed run is only read, never changed.
- Migration `0088_resume_execution_from_checkpoints.sql`: `resume_execution_from_checkpoints(...)` inserts the new run (copying context, trigger data, timeout) and copies the newest successful or skipped record of every step, in one transaction, so the pending-run recovery scan can never see the new run without its checkpoints. Idempotent per (source, key). Service role only. The engine's existing checkpoint resume (the one used after a worker restart) then skips the copied steps and continues at the failed step.
- `POST /api/v1/executions/[id]/resume`: owner, admin or member. Only failed runs. Refuses with 409 when a step's outcome is unknown (`RESUME_OUTCOME_UNKNOWN`), the same fail-closed rule as retry. Uses the workflow as saved now, so a fix to the failed step applies; refuses (`RESUME_COMPLETED_STEPS_CHANGED`) if any step that already ran was changed, rewired or removed, because its carried result would no longer match it. Label, position and pinned samples do not count as changes.
- Button "Resume from failed step" on the failed run page, next to "Run snapshot again". The blocked-retry message now points to it.
- What resume does not do: it re-runs the failed step itself. If that step failed with a clear error it is safe; if the outcome was unknown the resume is refused.
- Verified: unit tests (137) and the migration against a real PostgreSQL 16 (SQL test `supabase/tests/0088_...sql`, also registered in the disposable DB runner): checkpoints copied, failed step not copied, source untouched, idempotent key, non-failed and missing sources rejected, client roles cannot execute. 0087 snippets migration was verified the same way (`supabase/tests/0087_workflow_snippets.sql`: case-insensitive unique name, name and size checks, cascade).
- Not verified: a full engine run of a resumed execution against a live Supabase (the engine reads exactly the rows the SQL test proves are copied). Run one before relying on it in production.

## Cross-provider AI fallback with organization stored keys

- Decision (product owner): when the model policy allows fallback to a model from another provider, the key comes from the organization's stored provider credentials.
- `src/services/ai-fallback-credentials.ts`: for `openai` and `anthropic`, a provider key is usable only when exactly one distinct valid `api_key` credential exists for it across the organization's projects. None, or several different ones, means no credential, so that fallback candidate is rejected (`no_credential`) rather than guessing which account to bill.
- Agent run route: only owners and admins (who already manage stored credentials) can fall back to a stored key. Members keep the old rule: their own key is only ever sent to its own provider. A cross-provider attempt builds its own config with the stored key, never the caller's key.
- Unchanged and still authoritative: model allow-list, cost ceiling, daily budget reservation per attempt (recorded against the provider actually used), and the policy re-check before every provider call. Keys stay server side and are never logged or returned.
- Scope: only the agent run route. Workflow AI nodes are not changed.
- Verified by unit tests (138). Not verified against live providers or a live Supabase join on `credentials` and `projects`.

## Built-in templates: wired to real data (group A)

- All 40 built-in templates (20 starter, 20 premium) now read real data. AI steps get an explicit message built from the trigger and earlier steps, Slack and email text come from earlier steps, and routers and conditions evaluate what an earlier step produced instead of a constant. Each template carries a `sampleInput` that documents the JSON it expects (a webhook body or a manual-run input).
- Three templates had their true and false branches reversed against their own labels (vendor payment approval, order fraud preflight, receipt and invoice extraction). The logic and labels now agree: "Under $1k and low risk?", "Low-risk order?", "Totals match?".
- AI JSON replies are parsed with a helper that tolerates a markdown code fence. A reply that is not JSON fails the run rather than guessing, which is the safe outcome for risk and money checks.
- Still needed from the user after inserting (by design, because they are specific to the account): credentials, URLs for HTTP steps, connector and operation, sub-workflow id, and recipients that are not in the payload.
- Test 139 simulates every template on its sample input using the real router, condition, set-variable, iterator, mapper and aggregator executors, with stubs for steps that call out. It fails if a reference points at a step that does not run before it, a branch is unreachable, a router or condition is constant, or a message resolves to nothing.
- Two real bugs found and fixed on the way: the expression evaluator threw on `a || 'x'` when `a` was truthy and on `a && b` when `a` was falsy (test 140), and copy and paste of steps could rename a field that shared a step id inside `{{ }}` (test 135).
- Known limits: (the evaluator now supports `??`, see below). AI text cannot be safely embedded in a JSON string for an HTTP body, so the two HTTP-posting templates leave that body for the user. The iterator step outputs the list but does not run later steps once per item. Premium templates that read an earlier snapshot (competitor diff) have no storage to keep one.

## Templates gallery fixes (group C)

- Picking a template on a canvas that already has steps, notes or groups now asks: **Add to canvas** (places the template below what is there with fresh ids, keeps every step, connection, note, group and variable) or **Replace everything** (clears the canvas including notes and groups, one undo restores it) or Cancel. Escape closes the prompt first. An empty canvas inserts straight away. Decision by the product owner.
- Cards show a **Premium** badge (visual only, nothing is gated) and a **Needs:** line listing what the user must still connect (AI provider key, Slack or Gmail connection, request URLs, email recipient, custom connector, sub-workflow). The toast after inserting lists the same items.
- `src/lib/template-insert.ts` holds the pure logic (`templateSetup`, `addTemplateToCanvas`, `replaceWithTemplate`). Test 141 proves that once the listed items are filled in, all 40 templates pass the server validity check, so the lists are complete. The same function is the base for a guided setup checklist.
- Checked in a browser with mocked APIs: badge count, prompt, cancel, add (note kept), replace (note gone), undo.
- Not changed: the server-side `workflow_templates` table and install route are still separate from this gallery.

## Vendor payment template: always needs approval

- Decision (product owner): no payment is made without a human approving it. The old "auto-approve under $1k" path is gone. Invoices under $1k with a low security risk go to a Finance approval, everything else goes to the CFO. Both approval messages include the invoice and the AI security check.
- Test 139 now also guards every template: nothing that sends, posts or pays can run on any path without passing a human approval first.


## Spreadsheet step (Google Sheets, read and append)

- New workflow step "Spreadsheet" (`spreadsheet`). Operations: **Read rows** and **Append row(s)**. Provider: Google Sheets only. Decision by the product owner.
- It runs through the existing integration layer (`executeIntegrationOperation`), so the credential scope check, validity check and OAuth refresh apply. The credential must be a `google_sheets` connection in the same org and project.
- Settings: connection, spreadsheet id or full Google Sheets link, range (for example `Leads!A1:C100`), and for read: header row (on by default) and max rows (default 1000, cap 5000). Append takes a row or a list of rows (arrays or JSON text), max 1000 rows of 200 cells.
- Read output: `rows`, `headers`, `records` (one object per row keyed by the header), `count`, `truncated`, `range`. Later steps use `{{ sheet.records }}` or `$["sheet"].records`.
- Safety: appended text that starts with `=`, `+`, `-`, `@` or a tab/CR (and is not a plain number) is stored as text with a leading apostrophe, so webhook or AI text cannot plant a formula. Spreadsheet ids that could change the API host or path are rejected before any call.
- Retry: a finished read can be replayed, a finished append cannot (it would add duplicate rows). The doctor warns when an append has no human approval ahead of it.
- Wired into: palette, canvas node, property panel, validator, runtime support, doctor, AI workflow generator, next-step rules, typed ports, execution detail view, template setup list.
- Verified by unit tests (142) with a fake provider. Not verified against live Google Sheets.

## Premium templates: plan gate

- Decision (product owner): the 20 starter templates are free for everyone. Of the 20 premium templates, 4 are free to try (AI lead scoring and routing, Product review summarization, Multi-channel content atomization, Incident triage root cause). The other 16 need a Pro or Enterprise plan. Locked templates stay visible with a lock and open an Upgrade prompt.
- The gate is real, not visual. The 20 premium step definitions moved out of the browser bundle into `src/lib/premium-templates.ts`, which only the server loads. The browser gets `src/lib/template-catalog.ts` (name, description, category, "Needs" line, small preview), so a free account sees that a locked template exists but never receives its steps. `src/lib/workflow-templates.ts` still lists all 40 for the server and tests.
- `GET /api/v1/builtin-templates/[id]` reads the caller's organization plan from the database (never from the client) and returns the steps, or 403 with code `UPGRADE_REQUIRED`. A missing or unknown plan counts as free. Starters are served by the same route, the gallery uses its local copy for them.
- Gallery: the Premium badge, a lock on locked cards, a "Free to try" label for free accounts, and an Upgrade prompt. If the browser thinks the plan allows a template but the server says no (plan changed), the prompt appears too.
- New in-app Upgrade page (`upgrade` view): current plan, Free versus Pro and Enterprise, and the 16 templates an upgrade unlocks. Also reachable from Organization settings. The button goes to `NEXT_PUBLIC_UPGRADE_URL` if set. Until billing exists it says upgrades are set up by the team.
- Test 143: plan rules, server never returns steps for a locked template, catalog matches the definitions, and a guard that fails if any component imports the premium module.
- Update: a Paystack billing flow was added later in separate commits (`src/services/billing-paystack.ts`, migration 0094); it has not been reviewed or tried live here. At the time of this slice there was no billing flow, so an organization's plan had to be set by hand in Supabase. The premium templates are not yet reworked to be production ready (next).

## Premium templates: production-ready rework, group 1 (the 4 free-to-try)

- Lead scoring, Product review summarization, Multi-channel content atomization and Incident triage were reworked so a user edits the instructions and points them at their own spreadsheet, with no blank connector or guessed URL left in the way.
- Pattern: **Read** the user's own data from a Google Sheet (scoring rules, reviews, runbook), a clearly marked "EDIT THESE INSTRUCTIONS" system prompt, strict JSON output where a later step reads it (a mapper turns the AI JSON into real columns, a non-JSON reply fails the run), a human approval, then **Append** the result to the user's sheet.
- Lead scoring: reads "Scoring rules", AI scores 0 to 100, hot leads (70 or more) go through one approval, are logged in "Leads" and alerted to Slack, other leads go through one approval and are logged. Removed the blank "fetch domain data" and "CRM connector" steps.
- Review summarization: reads the "Reviews" tab (put the reviews to summarize there), summary to Slack and email after approval.
- Content atomization: drafts per channel, one approval per channel, row added to "Content queue". The old "transcribe the video" prompt was removed because the AI only receives text.
- Incident triage: reads "Runbook", AI proposes root cause or quotes the runbook fix, approval, then Slack and a row in "Incident log". Removed the two blank log and commit URL steps.
- Needs line now says "Google Sheets connection (2 steps)" style for repeated items.
- Test 139 now runs spreadsheet steps with stubs and requires an approval before every spreadsheet append. `bun run scripts/generate-template-catalog.ts` regenerates the browser catalog after any premium template change.
- Tab names and column headers in each template are suggestions. The user renames the range to match their own sheet.
- Not verified against live Google Sheets or live AI replies. 16 premium templates still to do.

## Premium templates: production-ready rework, group 2 (finance and security)

- Receipt/invoice extraction, Vendor payment approval, Cloud LLM budget guardrail and Security pre-flight now use the same pattern as group 1: read the user's sheet, editable AI instructions with strict JSON, a mapper that turns the JSON into fields, approval, then a sheet row.
- Receipt extraction: AI extracts vendor, invoice number, tax ID and totals. When subtotal plus tax matches the total, one approval then a row in "Expenses". Otherwise one approval, then a Slack alert and a row in "Needs review". Removed the blank QuickBooks/Xero connector and the unused "store" step.
- Vendor payment: reads "Purchase orders" and "Payment queue" (to catch duplicates), AI risk check, Finance approval for under $1k and low risk, CFO approval otherwise, then a row in "Payment queue". **The workflow no longer pays anything itself.** The blank "Issue payment" connector is replaced by queueing the approved invoice for the finance team, because a payment needs the user's own banking or accounting login, which a workflow cannot hold safely. Every path to the queue still goes through a human approval.
- Cloud budget guardrail: reads a "LLM usage" tab (date, provider, cost) instead of three blank usage URLs, then a mapper, a >20% check, approval, Slack and a row in "Cost alerts". The AI does the arithmetic (treats the latest date as today), so spot-check the first runs.
- Security pre-flight: fetches the changed files from the GitHub API (URL filled from the webhook's `repository` and `pull_request`), AI review, approval, Slack and a row in "Security reviews". It works on public repositories as shipped. The HTTP step refuses stored Authorization headers by design, so private repositories and posting the review as a PR comment needed a GitHub connection. That is now built, see the GitHub step section below.
- Not verified against live Google Sheets, GitHub or AI replies. 12 premium templates still to do.

## Premium templates: production-ready rework, group 3 (e-commerce and sales)

- Order fraud pre-flight, Abandoned cart recovery, Low-inventory alert and Churn warning follow the same pattern (read the user's sheet, editable AI instructions, strict JSON, mapper, approval, sheet row).
- Order fraud: reads "Order history", AI risk check. Low-risk orders are logged in "Orders cleared" **automatically** (the one deliberate write that runs without a person, because auto-clearing is the point of the template, and test 139 names it explicitly). High-risk orders need an approval, then Slack and "Orders held". The workflow does not ship or cancel orders.
- Abandoned cart: reads "Offer" and "Do not email". The AI must use the real discount code from the sheet (the old prompt let it invent one) and skips people on the list. Approval, send, then a row in "Recovery log".
- Low-inventory: reads "Inventory" instead of a blank URL. AI forecasts 7-day stockouts and gives a summary, approval, Slack and "Stock alerts". The AI does the arithmetic, so spot-check the first runs.
- Churn warning: reads "Account usage" and "Payment failures" and flags high-risk accounts in one run. After approval it alerts Slack and adds a row to "Churn watch", which replaces the blank Jira/Asana connector. It writes one summary row per run, not one task per account.
- Not verified against live Google Sheets or live AI replies. 8 premium templates still to do.

## Premium templates: production-ready rework, group 4 (sales, marketing, support)

- Autonomous inbound sales SDR: searches the knowledge base and reads a "Sales info" sheet (plans, pricing, booking link, sign-off). The AI may only use those, must not promise terms that are not in them, and says a teammate will follow up when unsure. Approval shows the full email, then send, then a row in "Sales replies".
- SEO and competitor monitor: still needs the user's competitor page addresses (up to three GET requests, which is real user input). New: reads earlier notes from "Competitor log" so the AI reports what changed, then after approval emails the report and adds this week's summary to the log. Pages arrive as raw content, so long pages may be cut off by the AI model's input limit.
- Smart ticket triage: reads "VIP customers" so VIP status is checked against data, not guessed. Every route (docs answer, standard draft, tier-3 escalation) waits for an approval, then lands in "Ticket queue" (escalations also alert Slack). Nothing is sent to the customer by the workflow, because no helpdesk connection exists yet.
- Knowledge base updater: reads "KB proposals" so duplicates are skipped, AI writes the FAQ entry, approval, then a row in "KB proposals" for the docs owner to publish. Replaces the blank Notion connector.
- Not verified against live Google Sheets or live AI replies. 4 premium templates still to do (HR).

## Premium templates: production-ready rework, group 5 (HR) and wrap-up

- AI resume screening: reads "Job descriptions", AI scores fit against the matching role only, with an instruction to ignore name, gender, age, ethnicity, nationality, religion, disability, marital status, photo and address. A recruiter approves, then a row in "Candidates". The AI ranks, it never rejects. Replaces the blank ATS connector.
- Interview scheduling: reads "Interviewer availability" instead of a blank calendar URL, AI picks the earliest 1 hour overlap, you approve, the candidate gets a confirmation email, and the slot is logged in "Interviews". **It does not create a calendar event** (needs the user's own calendar login). If no slot fits, the run ends and sends nothing.
- Onboarding checklist and Offboarding workflow: read "Onboarding standards" and "Offboarding standards", AI builds the checklist from the company's own standard tasks, approval, then a row in "Onboarding tasks" or "Offboarding tasks" and a Slack note to People Ops or IT. One row per person. Offboarding does not revoke any access itself.
- All 20 premium templates are now reworked: none uses a blank custom connector. The only inputs left are the user's own: AI key, Slack or Gmail connection, Google Sheets connection and sheet link, and in one template the competitor page addresses.
- Known limits across the premium set: the connection must be picked in each Sheets step (a guided setup checklist, Group B, would fix this), the engine cannot loop so batch templates write one summary row per run, and AI arithmetic in the budget, inventory and churn templates should be spot-checked. Nothing has been run against live Google Sheets or live AI replies.

## Guided setup: "Finish setup" (Group B)

- After a template is placed, a **Finish setup** dialog opens. The user picks each connection once (AI key per provider, Slack, Gmail, Google Sheets), pastes the spreadsheet link once, edits the tab and range of each Spreadsheet step, and fills the email recipient and any request addresses. It is applied to every step that needs it.
- It only fills what is still empty, so a connection or sheet already set on a step is never overwritten. A range is changed only when the user edited it.
- Input is checked in plain words first: the spreadsheet must be a Google Sheets link or id (same parser as the server, now in `src/lib/spreadsheet-id.ts`), request addresses must start with http, the recipient must look like an email.
- A "Finish setup (N)" button stays on the canvas after a template is inserted until nothing is missing. It works on whatever is on the canvas, so it also fits a workflow the user built by hand.
- Custom connectors and sub-workflows are still chosen inside the step.
- `src/lib/template-setup-apply.ts` holds the logic (pure, test 144); `src/components/canvas/template-setup-dialog.tsx` the dialog. Browser-checked with mocked connections.

## Template names that overstated what they do

Checked against the actual steps. Ids are unchanged, only names and descriptions.

- "Iterate items → process each" is now "List → count and first item" (the iterator does not run steps per item).
- "Iterate → aggregate stats" is now "Group a list by category" (it groups, it computes no statistics).
- "Gmail digest (manual)" is now "Email digest → Slack" (it summarizes emails you pass in, it never reads Gmail).
- "Slack command → AI response" is now "Slack command → AI answer", and says it does not post back to Slack.
- "GitHub PR → AI summary": the prompt and step said "diff", but GitHub's PR webhook has none. It now summarizes the PR details sent, and says to send a "diff" field to include code changes.
- "Autonomous inbound sales SDR" is now "Inbound sales reply assistant" (every reply needs approval, so it is not autonomous).
- "Cloud LLM budget guardrail" is now "Cloud LLM cost spike alert" (it alerts, it does not stop spend).
- "Knowledge base auto-updater" is now "Knowledge base update proposals" (it proposes entries, it does not update the knowledge base).
- Left as is, needs a decision: "Knowledge base lookup" and "Knowledge base Q&A" have identical steps apart from labels.

## Duplicate template removed

- "Knowledge base Q&A" (`rag-doc-q-and-a`) was identical to "Knowledge base lookup" (`rag-knowledge-lookup`) apart from step labels, so it was removed on the product owner's decision. "Knowledge base lookup" stays. Workflows already created from the removed template are unaffected, because inserting a template copies its steps.
- Built-in templates are now 39: 19 starter and 20 premium.

## Team templates (save, list, delete)

- The template gallery has a **Save current workflow** button (owners and admins only). It saves the canvas as a template for that organization only (`is_public` false, `org_id` set) in the existing `workflow_templates` table. Saved templates appear under a **Your team** chip, and owners and admins get a delete icon on them.
- Routes: `POST /api/v1/templates` (owner/admin, 2 MiB body, at most 100 per organization), `GET /api/v1/templates?scope=org` (this organization's own only), `DELETE /api/v1/templates/{id}` (owner/admin, only the caller's own organization, 404 otherwise).
- On save the server strips what belongs to one project (`src/lib/template-sanitize.ts`): connection ids, spreadsheet links, custom connector and sub-workflow choices, literal email recipients, request addresses with a query string, login or template, and headers named like auth, key, token, secret, cookie, password or signature. The author is told what was removed. Whoever uses the template fills these in with Finish setup.
- Limit: text the author typed (prompts, messages, a fixed request path) is kept, so authors should check it before saving. Team templates are not plan gated.
- Tests: `145-team-templates.test.ts`. Browser-checked with mocked routes (save, chip, delete, member sees no save button).

## Evaluator: `??` (nullish fallback)

- Expressions in Code and Condition steps now support `a ?? b`, which uses `b` only when `a` is null or undefined. Unlike `||`, it keeps `0`, an empty string and `false`. It chains (`a ?? b ?? c`) and works inside ternaries and arithmetic.
- Optional chaining (`a?.b`) is still not supported.
- Test: `146-safe-evaluator-nullish.test.ts`.

## Seeded duplicate templates removed

- Migration `0093_remove_seeded_duplicate_templates.sql` deletes the 3 public templates seeded by migration 0027 (Lead Intake & Qualification, Customer Support Triage, Daily Operations Digest). They repeated built-in templates. It only matches untouched seeds (public, no organization, no author, those names), so teams' saved templates are never affected, and workflows already created from them are copies and stay.
- Not yet applied to any database: it runs with the next migration push. Not run locally (needs Docker and the Supabase CLI).
- Billing: for now the Upgrade button needs only `NEXT_PUBLIC_UPGRADE_URL` and `organizations.plan` set by hand after payment.

## Run once per item (for-each on a single step)

- New "Run once per item" box in the property panel of these steps: Spreadsheet, HTTP Request, Slack Message, Send Email, Set Variable, Formula, Safe Expression, Custom Connector. Put a list reference in it, for example `{{ read.records }}`. Optional "Most items" (default 50, at most 200).
- Inside the step: `{{ item.field }}` is the current entry, `{{ index }}` its position from 0, `{{ total }}` the list length. The step's result is `{ results: [one output per item], count, total }`, used later as `{{ step_id.results }}`.
- It is still one step to the engine, so saved progress, approvals and resume work as before. Items run one after another and stop at the first failure.
- Safety: a list that is not a list, or longer than the limit, fails before anything runs. If the first item fails, it is a normal failure that can be run again. If a later item fails, the step is marked "outcome unknown" (code `FOR_EACH_PARTIAL`), so resume is blocked until someone checks what the earlier items already did. A Slack or email step still needs one approval directly before it; that one approval covers all its items.
- Not supported (the editor and the validator refuse it): approvals, triggers, sub-workflows, branching steps. AI steps are supported, see the next section. Looping a chain of several steps is also not supported.
- "Test this step" on a repeating step uses the first item only.
- Code: `src/services/for-each.ts`; wiring in `execution-engine.ts`, `dag-validator.ts`, `property-panel.tsx` and the test-step route. Tests: `147-for-each.test.ts`. The engine wiring itself is covered by a source check and by running the real Set Variable step per item, but there is no engine run against a database yet, so try it once in a live run (it is part of the live trial).

## Run once per item for AI steps

- AI Completion, OpenAI Completion and Knowledge Base Query steps can now repeat per item. Their list is capped lower because every item spends tokens: default 20, at most 50.
- Budget: before item 1 the engine adds up the estimate for every item and compares it with what is left of the organization's daily AI budget (read only, `get_ai_budget_usage`, nothing reserved). If it does not fit, the step fails with `AI_DAILY_BUDGET_EXCEEDED` and nothing is spent. Then each item checks the model policy, reserves its own share, runs, and settles its own actual usage (reservation id `<execution>:<step run>:<item number>`), so the usage ledger shows one entry per item.
- The up-front check is advisory (another run may use budget meanwhile); the per-item reservation is the real limit. If it fails part-way, the step stops. Earlier items' usage is already settled. Like other repeating steps, a stop after item 1 marks the outcome unknown and blocks resume, so the whole workflow is run again after review (the earlier AI answers are not kept).
- Not run against a database yet: the per-item reserve and settle calls reuse the same functions as a single AI step, with source-level and unit tests only. Try it once in the live trial.
- Tests: `147-for-each.test.ts`, `148-ai-budget-peek.test.ts`.

## GitHub step (read PR files, comment on a PR)

- New step "GitHub (pull requests)" with two actions. **Read pull request files** returns `diff` (all changes as one text block, cut at 60,000 characters), `files`, `filenames`, `count` and `truncated`; it keeps at most 300 files (default 100) and shortens any single file diff at 20,000 characters. **Comment on pull request** posts a comment and returns `commentId` and `url`.
- It uses a GitHub connection of the project (OAuth with the `repo` scope, or a personal access token), so private repositories work. The repository is `owner/repo` or a github.com link, the pull request number can be a template such as `{{ webhook.trigger.pull_request }}`. Owner, repo and number are checked before any request so nothing odd reaches the API path.
- Safety: a comment is never retried automatically and blocks a later automatic re-run, like other write steps. The Workflow Doctor warns when a comment has no Human Approval right before it. Agents were not given the new operations (they only get the fixed read and proposal lists).
- The Security pre-flight template now reads files through this step and posts the approved review as a pull request comment, to Slack and to the log sheet. Its setup list asks for a GitHub connection, and Finish setup can apply one to both GitHub steps. The HTTP step with a public API address is gone from that template.
- The comment is posted as the connected GitHub user. Needs `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET` on the host for OAuth sign-in, or a token credential.
- Not verified against live GitHub. Tests: `149-github-node.test.ts` (with GitHub replaced by fakes).

## Google Calendar step (create an event)

- New step "Calendar Event (Google Calendar)" and a new Google Calendar connection (same `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` as Sheets and Gmail, but its own sign-in). It asks only for the `calendar.events` scope (create and edit events), not full calendar access.
- Fields: title, start, end, attendees (emails, comma or line separated, or a list), description, location, Google Meet link on or off, email invitations on or off (default on: Google emails the attendees), calendar (the connected user's main calendar by default). Result: `eventId`, `url`, `meetLink`, `start`, `end`.
- Times must be ISO 8601 with an offset, for example `2026-05-12T14:00:00+01:00` or ending in `Z`. A time without an offset, an impossible date (30 February), an end that is not after the start, or an event longer than 24 hours stops the step before anything is sent. Attendees are checked as email addresses (at most 50), the calendar id is checked before it goes into the address.
- Safety: creating an event is never retried automatically and blocks a later automatic re-run. The Workflow Doctor warns when there is no Human Approval right before it. Agents were not given the operation.
- The Interview scheduling template now creates the event and invites the candidate after the approval (in parallel with the confirmation email and the log). The AI also returns `startIso` and `endIso`, converted from the sheet's date, time and timezone. The approval message shows those times, so check them before approving: the AI does the conversion.
- The setup list and Finish setup ask for a Google Calendar connection.
- Limits: it only creates events (no reading free and busy times, no updating or deleting). Google may show an "unverified app" screen for the calendar scope until the Google app is verified. Not verified against live Google; tests use fakes (`150-calendar-node.test.ts`).

## Zendesk ticket step (read, reply, internal note, update)

- New step "Zendesk Ticket" and a Zendesk connection. The connection uses Basic auth with the agent email and an API token (username and password fields, or an API key written as `email:token`). The Zendesk subdomain is a step setting, not part of the connection.
- Operations: read ticket, public reply, internal note, update ticket (status new/open/pending/hold/solved, priority low/normal/high/urgent, up to 20 tags added). Result carries the ticket details and a link to the ticket in the agent view. Long descriptions are cut at 10,000 characters.
- The subdomain accepts `acme`, `acme.zendesk.com` or a full Zendesk address, and is checked before any request goes out, so a request can only ever reach `*.zendesk.com`.
- Safety: only reading is retried automatically. Replies, notes and updates are never retried and block an automatic re-run. The Workflow Doctor warns when there is no Human Approval right before a write. Agents were not given these operations.
- Smart ticket triage now writes an internal note on the ticket after each approval path (the escalation path also sets priority to high and adds the tags `ai_triaged` and `escalated`). The webhook body must include `ticket_id`. Notes are internal only, nothing is sent to the customer.
- The setup list and Finish setup ask for a Zendesk connection and subdomain. The subdomain parser lives in `src/lib/zendesk-subdomain.ts` because the setup dialog runs in the browser and must not import server code (a guard test checks this).
- Limits: not verified against a live Zendesk account; tests use fakes (`151-zendesk-node.test.ts`). No ticket search or creation.

## Freshdesk ticket step (read, reply, private note, update)

- New step "Freshdesk Ticket" and a Freshdesk connection (the agent's API key; the domain is a step setting). Domain accepts `acme`, `acme.freshdesk.com` or a full link, and is checked so the key is only ever sent to `*.freshdesk.com`.
- Operations: read ticket, public reply (emails the customer), private note, update (status open/pending/resolved/closed, priority low/medium/high/urgent, tags). Freshdesk replaces tags on update, so new tags are merged into the current ones first (nothing is removed).
- A comment is sent before any status, priority or tag change. If the later change fails, the error says the comment was already added.
- Safety: only reading is retried. Writes are never retried and block an automatic re-run. The Workflow Doctor warns when a write has no Human Approval right before it. Agents were not given these operations.
- No template uses it yet, so Finish setup does not ask for Freshdesk values. Not verified against a live Freshdesk account; tests use fakes (`152-freshdesk-node.test.ts`).

## Help Scout conversation step (read, reply, private note, update)

- New step "Help Scout Conversation" and a Help Scout connection. Help Scout's API (Mailbox API 2.0) accepts only OAuth tokens, so the connection stores the customer's own Help Scout app ID (user name) and app secret (password), made under Your Profile, My Apps. Each run swaps them for a short-lived token (client credentials), so no sign-in popup and no LaylaFlow-owned Help Scout app or environment settings are needed.
- Operations: read conversation (subject, status, tags, customer, first message as plain text, the last 5 messages), public reply (emails the customer), private note, update (status active/pending/closed, tags). Tags are merged into the current ones. There is no priority in Help Scout. Spam is not offered.
- A reply is sent to the customer found on the conversation; if none is returned the reply is refused. Actions run in order (comment, status, tags) and if a later one fails the error says what already happened.
- The step is given the conversation number from its Help Scout address. Wrong app ID or secret gives a plain "sign-in failed" message.
- Safety: only reading is retried. Writes are never retried and block an automatic re-run. The Workflow Doctor warns when a write has no Human Approval right before it. Agents were not given these operations.
- No template uses it yet, so Finish setup does not ask for Help Scout values. Not verified against a live Help Scout account; tests use fakes (`153-helpscout-node.test.ts`).

## Migration numbers fixed

- Three migrations added in separate commits reused numbers already taken (0083, 0084, 0085), which would break a database deploy and failed the "no two migrations share a number" test. They were renumbered to 0094 (billing_paystack), 0095 (gdpr_erasure_log) and 0096 (audit_log_chaining), and later `0086_connector_marketplace` (which clashed with `0086_agent_proposal_second_reviewer`) to 0097. The SQL is unchanged. If any database already applied them under the old numbers, record them there under the new numbers instead of running them again. New migrations should take the next free number after a fresh `git pull`.

## Billing review: two fixes, and open questions

Reviewed the Paystack billing commits (read only, nothing tried live). Fixed two confirmed bugs (`154-billing-fixes.test.ts`):
- The monthly execution count ignored the organization and counted every execution on the platform, so one busy organization could use up everyone's limit. It now counts only the executions of the organization's own projects.
- The Paystack webhook answered success even when saving the plan failed, so Paystack would not retry and a paid plan could be lost. It now answers 500 when the save fails.

Found but not changed (need a decision):
- An organization whose plan was set by hand (plan `pro`, no subscription status) is treated as Free by the run limit, because only status `active` counts. The Upgrade page and premium templates still read `plan` directly, so the two disagree.
- A cancelled or past-due organization keeps `plan` = `pro`, so premium templates stay unlocked even though run limits drop to Free.
- Only the monthly execution cap is enforced. AI tokens, active workflows and members are in the limits table but not checked. Runs started by API token (webhooks, schedules) skip the check.
- Prices are charged in USD. A Paystack account must have USD enabled; many Nigerian accounts are NGN only.
- Any member can start a payment for the organization (no owner or admin check on the initiate route).

## Billing decisions, part 1: effective plan and who can pay

Decisions taken by the owner on the billing questions, first part (`155-effective-plan.test.ts`):
- A plan set by hand (no subscription record) is honored: Pro stays Pro for run limits too.
- A cancelled or past-due subscription keeps its plan until `current_period_end`, then drops to Free. Expired, or an unknown status, is Free at once.
- The plan is worked out in one place (`resolveEffectivePlan` in `src/lib/plan-limits.ts`) and used by the run limit, the usage endpoint and the premium template gate. When a paid period has ended the stored `plan` is written back to Free, so the Upgrade page and the template lock icons match. There is no scheduled job: this happens the first time something asks (a run, the usage page, opening a template), so a lapsed organization can look Pro in the interface until then, but the server never serves it a premium template or Pro limits.
- Only owners and admins can start a payment. A plain member gets: "Only an owner or admin can change the plan. Ask one of them to upgrade."
- Parts 2 and 3 (webhook and schedule runs, active workflows, monthly AI tokens) follow in separate slices.

## Billing decisions, part 2: active workflows and trigger runs

(`156-trigger-limits.test.ts`)
- **Active workflows.** Turning a workflow on (the only place a workflow is switched on is the workflow update route) is refused with HTTP 402 and "Your Free plan allows 3 active workflows. Turn one off, or upgrade to turn on more." when the organization is already at its plan's cap (Free 3, Pro 50, Enterprise none). Turning one off, or saving an already-active workflow, is never blocked. Uses the effective plan from part 1.
- **Webhook runs.** A webhook delivery over the monthly run cap is answered with 402 before its delivery is reserved, so nothing is left half-done. If the check itself fails, the webhook is accepted: billing trouble never drops a customer's events. Senders that retry on errors will retry; that is expected.
- **Scheduled runs.** A schedule over the monthly cap skips that occurrence (it is not retried) and moves on to the next one. A failed check runs the schedule.
- **API tokens.** Runs started through the execute route by an API token were skipped by the cap; they are now checked like signed-in users, so a token cannot be used to go past the cap.
- Not blocked by the cap: sub-workflow child runs (they do count toward it), retries and resumes of an existing run, and runs started by MCP tools.
- Part 3 (monthly AI tokens) follows.

## Billing decisions, part 3: monthly AI tokens

(`157-monthly-ai-cap.test.ts`, migration `0099_ai_month_usage.sql`)
- Every AI request first checks the plan's monthly AI token cap (Free 50,000, Pro 2,000,000, Enterprise none), using the effective plan from part 1. Usage is what the organization has used or reserved since the 1st (same accounting as the daily budget). A request that would go past the cap is refused before the daily budget is touched, with: "Your Free plan includes 50,000 AI tokens a month and 49,000 are used or reserved. Upgrade for more, or wait until the 1st of next month." Error code `AI_PLAN_LIMIT_REACHED`.
- It covers workflow AI steps, agents, AI integrations, RAG, knowledge base, workflow explain, generate and debug. A "Run once per item" AI step checks the whole list against the month's remaining tokens before running anything, so it never stops half-way because of the plan.
- The existing daily budget is unchanged and still applies on top.
- **Apply migration 0099 first.** If the usage function is missing or the lookup fails, AI keeps working, the monthly cap is not enforced, and an error is logged ("the monthly cap is not being enforced"). This is deliberate: billing trouble must not stop customers' AI, and the daily budget still limits spend.
- The 50,000 Free figure is small (a few dozen AI runs). It is the value already in the limits table, not a new decision. Change `PLAN_LIMITS` in `src/lib/plan-limits.ts` if it should be higher.
- The estimate is used, like the daily budget: a request is refused if used plus its reserved estimate would pass the cap, even if the real usage would have been smaller.
- Not done: the billing page does not yet show AI tokens used this month.

## Billing page: AI usage and a way to open it

(`158-billing-ai-usage.test.ts`; browser-checked with the free, used-up, unreadable and no-cap cases)
- The usage endpoint (`/api/v1/billing/usage`) now returns `aiTokensThisMonth` next to the cap. It is read for every plan (including Enterprise, which has no cap), and is `null` when it cannot be read.
- The Billing page shows an "AI tokens this month" bar under the executions bar: used out of the cap, amber above 80%. When all of it is used it says: "You have used all of this month's AI tokens. AI steps will not run until the 1st of next month, or until you upgrade." If usage cannot be read it says "Not available right now" and shows no bar. The AI cap in the limits grid is now written with commas.
- **The Billing page was not reachable before:** nothing in the app opened it, so the Paystack Upgrade buttons could not be used. It is now a real view (`billing`). Settings, under General, has a "Plans and billing" button, and the Upgrade page has the same button. No sidebar entry, by choice.
- The Upgrade page text "Online checkout is not open yet" (shown when `NEXT_PUBLIC_UPGRADE_URL` is not set) predated Paystack; it now says "Use Plans and billing to upgrade online. If it does not work yet, contact the LaylaFlow team to upgrade."

Note: the monthly AI usage migration was first numbered 0098, then renumbered to `0099_ai_month_usage.sql` when another commit took 0098 (`0098_node_comments`). It had not been applied anywhere. The migrations to apply, in order, include 0094 to 0097 (renumbered earlier), 0098 (node comments) and 0099.

## Paystack return address fixed

- After paying, Paystack sent people to `<APP_URL>/settings/billing?ref=...`, a page this app does not have (it only serves `/` and `/api`), so they would have landed on a 404 straight after paying. The return address is now `<APP_URL>/?billing=return&ref=...`. The app opens the Billing page for it, which says "We are confirming your payment" and looks again every 3 seconds (up to 10 times) until the plan changes, then "Your plan is now active". After 10 looks it says the confirmation has not arrived yet and to refresh later or contact support. Browser-checked with a plan that switches from Free to Pro on the third look.
- `docs/LIVE_TRIAL.md` now lists the Paystack settings and webhook address, and has checks 13 (billing) and 14 (plan limits); failure cases are check 15.

## Audit fix: marketplace install count (2026-11-17)

`installConnector` called a database function `increment_install_count` that did not exist, and its fallback never ran because supabase-js returns `{ error }` instead of throwing. Migration 0106 adds the function (one atomic update, service role only) and the caller now checks the returned error and only logs it, since the install itself has already worked. Test 160. Not applied to any database yet.

## Audit fix: one data pinning system (2026-11-17)

There were two. The working one is in the node test panel (`data.pinned`, src/lib/node-test.ts). The newer one (`__pinnedOutput`, src/lib/data-pinning.ts) was never read by the engine and its button had already been removed, leaving only a badge overlay nothing could switch on. The newer code, its overlay and its test (143) are removed. The "Data Pinning" entry in the docs assistant promised that test runs skip live calls and that a "Pin data" button exists on every node, which was not true; it now describes what the test panel does.

## Audit fix: audit log chain is safe under concurrency and can be checked (2026-11-17)

The chained audit writer was switched on in an earlier commit. This slice closes the gaps left in it:
- Two entries written at the same moment could both follow the same previous entry and fork the chain. Migration 0107 allows one successor per previous hash; the writer retries from the new latest entry when it loses (up to 8 times).
- Each entry is now strictly later than the one before it, so ordering by time is the chain order.
- `verifyAuditChain` read at most 1,000 rows and treated a failed read as "no entries, valid". It now reads every page and throws on a database error.
- New `GET /api/v1/organizations/{id}/audit-chain` (owner or admin, own organization, 5 checks a minute) so the check can be run; before this nothing called it.
- Not covered by the hash: the entry's metadata, IP address and user agent. A change to those would not break the chain.
- Deleting an organization's entries during a data erasure removes the chain with them, which is intended.
Tests 131 and 161. Migrations not applied to any database yet.

## Audit fix: AI chat is reachable (2026-11-17)

AI chat mode existed but nothing opened it, and its "Run now" button applied the draft to the canvas without saving it and then ran the previously saved workflow, so it could run a different workflow than the one just described. The other author's cleanup also deleted the file, so it was restored and reworked: an "AI Chat" button in the canvas top bar opens a dialog (rendered on the page body so toolbars cannot cover it); each message is sent with the earlier requests so changes refine the draft; "Review on canvas" passes the draft to the same review step as the AI Draft button (steps that change things, settings still missing) and nothing is applied, saved or run from the chat. Checked in a browser with the API mocked, test 162.

## Audit cleanup: documentation, settings and unused code (2026-11-17)

- `.env.example` now lists every setting the code reads that was missing (backup GitHub destination, public address, data encryption key, rate limits, MCP origins, local AI address, Gmail sender, Salesforce address, Flutterwave and M-Pesa billing).
- `docs/PHASE_4_ENTERPRISE.md` listed three migrations under their old numbers; now 0094, 0095 and 0096.
- Removed unused code: `src/services/template-engine.ts` and `src/lib/config.ts` (nothing imported them) and `src/lib/workflow-parameters.ts` with its test 146 (named inputs for sub-workflows, never used by the product; decided to remove for now, can be rebuilt as a proper feature).

## Audit fix: rate-limit warning in Workflow Doctor (2026-11-17)

`src/services/rate-limit-awareness.ts` was built and tested but never called, and it looked for Iterator and Loop steps. Iterator only reshapes a list (later steps still run once) and Loop has no runtime, so it would have warned about the wrong thing. It now looks at steps set to "Run once per item", which run their items one after another with no pause, and warns when the step's "Most items" is above the service's burst limit (Slack 20: the default of 50 triggers it; Gmail, HTTP and OpenAI never do). The Doctor shows it as a warning in a new "limits" group that points at the step. A refused write is not retried, so a long Slack list could stop partway through; that is what the warning is about. Tests 124 and 140. The limits are conservative published defaults, not live values.

## Audit fix: docs assistant no longer spends the platform's AI key for anyone (2026-11-17)

`POST /api/v1/docs/chat` was open to anyone and called OpenAI with the platform's own key, with no budget, and was limited only per address. Now:
- Anyone gets the best matching help article (no AI, no cost, 10 a minute per address).
- A signed-in person gets an AI answer, after their organization's model policy, with the answer reserved against and settled in the organization's AI budget (daily and monthly plan cap), limited to 10 a minute per person. API tokens are treated as anonymous.
- When the budget is used up or the policy refuses the model, the person gets the help article and a short notice, shown in the chat.
New helper `tryGetSessionContext` in api-handler.ts. Test 127 (the guard that pins which routes reach a provider) now describes this rule; new test 163.

## Audit fix: public forms for the Webhook Trigger step (2026-11-18)

The old form code was never connected and built its page from unescaped text. It was replaced (commit 38c50bd plus the editor settings):
- On a Webhook Trigger step, "Public form" turns on a form with a title, description, thank-you text and fields (text, email, number, long text, choice, phone, web address, tick box). The page is at `/f/{webhook path}`; anyone with the link can use it. The webhook endpoint still has to be active in Webhooks, the workflow active and valid.
- Only the declared fields reach the workflow as `{{ trigger.fieldname }}`; extra values are dropped, choices and formats are enforced, numbers arrive as numbers. The run is recorded as triggered by "form".
- The page is a React page, so labels and choices can never become markup. A hidden "website" field catches bots (they get a normal success answer and no run). Submissions are limited to 10 a minute per address and 120 a minute per form, and the limiter fails closed. Bodies over 64 KB are refused. The plan run limit applies. The page and API never show workflow or project ids.
- Saving a workflow with a switched-on form that has no fields, duplicate or reserved names, or a choice field without choices is refused with a plain message. Workflow Doctor adds an info note that the form is public.
- Not included yet: file uploads, captcha, per-form allowed domains, and a form that does not need an active webhook row. Tested with fakes (test 164) and in a browser for the editor settings; the public page itself was not loaded in a browser because it reads the database on the server.

## Audit fix: Ask LaylaFlow AI button is mounted (2026-11-18)

The docs chatbot widget existed since it was added but nothing rendered it, so no one could open it. It is now shown on every signed-in page except the canvas (where a floating button would cover the toolbars). Checked in a browser; test 163 pins the mount.

## Review of the other workers' code (2026-11-18)

I checked the files added by the "LaylaFlow Expansion", "Z.ai Code" and "Z User" commits: unused files and functions, files cited in the docs, database functions and tables, settings, stub markers, API inventory. Most of it is real and wired. Findings and what was done:
- **Feature flags did nothing.** Storage and an API existed, but no code checked any flag, so the `execution_enabled` "kill switch" had no effect. Now `startExecution` refuses new runs for an organization whose flag is off (manual, webhook, form, schedule, API, MCP; runs in progress finish; the API answers 403, a webhook 503). If the flag cannot be read, runs are allowed. The other nine flags gated nothing and were removed. Cached for 60 seconds per server process. Test 129.
- **Paystack and Flutterwave granted plans from the signed webhook body alone.** The provider verify functions existed but were never called, and the amount was never compared with the price. Now a successful charge is checked with the provider's own record (status, reference, currency, amount at or above the plan price), and the organization and plan come from that record. A payment that does not qualify is logged and answered 200 (no retry); a provider outage answers 500 so the provider retries. Paystack `subscription.create` takes the plan from the configured plan code, not metadata. Tests 154 and 163.
- **A failed plan save could lose a paid plan.** The replay guard records a delivery before processing, so after a 500 the provider's retry was answered as a duplicate and never processed. Both webhooks now release the record on failure.
- **API inventory** was missing 8 routes; regenerated. **Settings** for queue fairness and the health monitor were missing from `.env.example`; added.
- Looked at and fine: all database functions and tables exist, background sweeps are started by the worker, the schedule trigger is synced on validation, no stub markers. `src/sdk/laylaflow-client.ts` is a standalone client library nothing in the app imports, by design.
- Built-in templates are now 42: 22 starter and 20 premium. Three starters use the Chat Model, Memory and Tool plug-ins (see docs/CANVAS_SUB_NODES.md).

- Connectors now have LaylaFlow's own "Flight Path" look: right-angled rounded lanes, indigo-to-teal line, paper-plane head, pill-shaped ports (indigo out, teal in). Colours and shapes live in src/lib/connector-style.ts; test 161 guards it.

## Migrations applied to a real Postgres for the first time (2026-11-18)

All 111 migrations were applied in order to a real PostgreSQL engine (an in-memory PGlite with stand-ins for Supabase's auth and realtime schemas; pgvector was replaced by an array column, so vector search itself was not exercised). Four failed and are fixed:
- **0058** (invoice import): an IF condition contained a bare `CASE ... THEN`, and PL/pgSQL ends the condition at the first THEN, so the function never compiled. Wrapped in parentheses.
- **0078** (MCP run approval gate): `api_token_id` was `text` but references `api_tokens.id`, which is `uuid`. Changed to `uuid`. If your database already ran 0078, check with `select data_type from information_schema.columns where table_name='mcp_run_requests' and column_name='api_token_id'`; code passes the token id as a string either way.
- **0104** (Git Sync): `credential_id` was `uuid` but references `credentials.id`, which is `text`. Changed to `text`.
- **0111** (snippet versioning): used `add constraint if not exists`, which Postgres does not have. Now drops then adds, so it can be re-run.

The 32 SQL test scripts were then run against the migrated database. Seven failed; five were test fixtures that no longer matched the schema, and two assertions were wrong (0101 and 0103). Fixed in the tests (organization slugs, one active organization per user, a function that returns an empty row rather than no row, a pause test that reused an already-waiting run). Still failing on this stand-in database: 0069 and 0091, which hit membership rules triggered by my minimal auth stand-ins; not confirmed as product bugs.

- Canvas: drag the end of a connector onto another step to move it (refused moves leave it alone), and letting go of a dragged connector on empty canvas opens the "pick next step" menu, placing the step where it was dropped. Test 162 and browser spec canvas-connectors.cjs cover it.

## Event triggers (polling): Gmail new email, Google Sheets new row, GitHub new issue (2026-11-18)

Work package: "Event triggers (polling) for LaylaFlow" — the framework plus three providers, exactly that scope. LaylaFlow could only start a workflow three ways (webhook, manual, schedule); a workflow can now also start when something happens in an app, via polling. No new dependencies, no second scheduler or queue, no engine changes.

**How it works.** The `event_trigger` node picks an integration (gmail | google_sheets | github), its one event (new_email | new_row | new_issue), a project credential, per-event config and a poll interval (60–3600 s, default 300). Validation provisions a `workflow_event_triggers` row (migration 0113) from the node on the persisting path only, beside the schedule-trigger sync (same contract: select-then-write, missing node is a strict no-op, everything invalid becomes a warning, `is_valid` untouched). The execution worker claims due triggers every 30 s through `claim_due_event_triggers` — a service-role, skip-locked RPC with 5-minute abandoned-claim recovery and a claim token, mirroring `claim_due_schedules`; commits only take effect when they present that token (fenced). Each provider module in `src/services/event-triggers/providers/` turns one bounded API call into cursor-delimited events. The first poll of a new trigger is a baseline: the cursor is recorded at "now" and nothing fires, so a new trigger never replays old history. Every new event becomes exactly one execution through `startExecution` with `triggeredBy: 'event'`, `requireActive: true` and `triggerIdempotencyKey = event:<triggerId>:<eventId>` — the engine's existing unique index does the dedupe, so `EXECUTION_ORG_MAX_RUNNING` and the per-org ceiling apply as-is. The cursor advances only after the execution exists durably, one event at a time in order: a crash mid-batch re-delivers nothing twice (idempotency key) and loses nothing (cursor sits at the last delivered event). Failures never advance the cursor: 429/5xx back off exponentially (cap 1 h), 401/403 and revoked/moved/mismatched credentials disable immediately with a plain message, and 10 consecutive failures disable the trigger. The workflow, project, credential (project + org + integration match, verified every poll), org execution kill switch and plan run limit are all re-checked on every poll; inactive/invalid/deleted workflows and over-limit orgs skip and disable. Payloads are truncated to 64 KB before becoming triggerData; providers emit whitelisted fields only; `last_error` is sanitized and bounded at 500 chars; logs never receive payloads or tokens. A per-org cap on enabled triggers (free 3, pro 25, enterprise unlimited) is enforced at sync time by saving the row disabled with a warning — never a crash.

**Provider specifics.** Gmail `new_email`: `users.messages.list` with the node's `q`/`labelIds`, one bounded scan page (100), at most 25 delivered oldest-first; cursor = last seen internalDate + id set for the same millisecond; payload = id, threadId, from, to, subject, snippet, date, labels (no body). Google Sheets `new_row`: reads the configured range, cursor = data rows already seen (header respected); a shrinking sheet resets the cursor, logs a notice and fires nothing. GitHub `new_issue`: `state=open, sort=created, direction=desc, since` pre-filter, pull requests skipped client-side, cursor = last created_at + id set for the same second; payload = number, title, user login, labels, url, body truncated at 4000 chars.

**Canvas and API.** The Event Trigger appears in the palette with typed trigger ports, next-node suggestions, canvas preview (`gmail · new_email`), a property panel (integration, event, credential select filtered by integration, per-integration config fields, interval, enabled) and a read-only status line (status, last polled, next poll, last error) fed by the new API. `GET /api/v1/event-triggers` is org-scoped and read-only (cursor and credential references deliberately excluded); OpenAPI regenerated (136 paths / 198 operations).

**Changed files:** `supabase/migrations/0113_event_triggers.sql`, `supabase/tests/0104_event_triggers.sql` (wired into CI and `scripts/test-disposable-db.mjs`), `src/services/event-triggers/{types,helpers,index}.ts`, `src/services/event-triggers/providers/{gmail,google-sheets,github}.ts`, `src/services/event-trigger-sync.ts`, `src/services/event-trigger-poller.ts`, `src/services/event-trigger-status.ts`, `src/services/execution-worker.ts` (sweep wiring), `src/services/node-executors/triggers.ts` + `src/services/node-executor-registry.ts` (executor), `src/lib/{types,validations,node-config,canvas-graph,typed-ports,next-node-rules,db}.ts`, `src/components/canvas/{custom-nodes,property-panel}.tsx`, `src/app/api/v1/workflows/[id]/validate/route.ts`, `src/app/api/v1/event-triggers/route.ts`, `src/app/api/v1/docs/openapi.generated.json`, `src/__tests__/174-event-triggers.test.ts`. Also `src/components/canvas/flow-edge.tsx` + `src/__tests__/162-canvas-flight-path-design.test.ts` in the separate commit 8db272a: main was red before this work (a `useStore` import and the `EdgeProps.sourceHandleId` prop name, per @xyflow/react 12.11.3; the Flight Path design test pinned the broken identifier, updated in place — the branch-color contract is unchanged).

**Verification:** `bunx tsc --noEmit` clean; `bun test` 2,833 pass / 0 fail (55 new tests in 174: helpers, provider parsers against recorded fixtures, sync create/update/disable/no-op/plan-cap rules, and poller behavior through the fake DB with injected providers — baseline fires nothing, exact idempotency key, cursor-only-after-success, crash mid-batch, 25-cap continuation, exponential backoff, 10-strike auto-disable, immediate 401 disable, cross-project credential refusal, wrong-integration credential refusal, inactive/deleted workflow, orphaned node, kill switch, plan-limit disable, payload truncation, no-secrets guarantees, registrations, route/service contracts, worker/migration/harness contracts); `bun run lint` 0 errors (11 pre-existing warnings). The Sheets parser test caught a real defect (row payloads read with the wrong index) — fixed.

**Honest limitations.** Nothing has been run against real Gmail, Sheets or GitHub; provider payloads, header shapes and error bodies are handled per the documented APIs and pinned by fixtures, but live behavior is unverified. The SQL regression (0104) and migration 0113 have not been executed here — this environment has no Docker/Supabase CLI; CI runs them on the disposable database. No browser check of the canvas node was possible for the same reason (no local Supabase/Redis in this environment); palette/panel wiring is pinned by the bidirectional registry and schema tests instead. A burst of more new Gmail messages than one 100-message scan page between polls can leave the oldest overflow behind the cursor (Sheets and GitHub cursors have no such window); page-by-page backward scanning was deliberately not built to keep per-poll work bounded. Re-enabling a trigger that auto-disabled for inactive/plan/kill-switch reasons currently requires re-validating the workflow (the activation flow does not re-run the sync). Gmail message ids are opaque strings: tie ordering within one millisecond is id-lexicographic, deterministic but otherwise arbitrary.

## Collaboration correctness: member identity fix, route tests, RPC error surfacing (2026-11-18)

Work package: "Collaboration correctness & audit trail" — slice A1 only (the team-management surface's identity contract), verified against real gaps found by repository inspection; invites/roles/audit-chain infrastructure already existed and was not rebuilt.

**Bugs fixed.** (1) The members dashboard sent the `organization_members` row id as `userId` for role changes and removal, while the API (and the actor-bound RPCs behind it) address members by the auth user's uuid — every role change or removal from the UI was answered with "Member not found". `OrgMember` now carries `userId` (null for pending invitations, which have no user yet) and `status`; the dashboard sends `userId` and hides member actions for non-active rows. (2) The actor-bound membership RPCs throw plain PostgrestError objects, and `publicMembershipError` only maps `Error` instances — so the whitelisted, membership-safe messages (e.g. "Only the organization owner can grant the owner role") never surfaced; every RPC failure degraded to the generic fallback. `updateUserRole`, `removeMember` and both `inviteMember` RPC paths now wrap rpc failures as real `Error`s with their (already DB-sanitized) messages. (3) `supabase-service.ts` also gained no behavior change beyond these — list mapping and the invite flow's 503-on-delivery-failure path are unchanged and now pinned by tests.

**Test infrastructure.** New route-level suite `src/__tests__/175-org-members-route.test.ts` (18 tests) drives the real route module through the session fixture (genuine RS256 JWTs against a local JWKS, in-memory tables, intercepted RPCs): sign-in and role gates for all four verbs, the identity contract (RPC receives the auth-user uuid, not the row id), pending invitations listed with `userId: null` and not addressable, invite of a brand-new email (actor-bound RPC + provider email + no role-to-owner invitations through this API), activation path for existing users consuming the pending row without duplication, 503 with a generic message and no internal relay detail when email delivery fails, self-change/self-removal refusals, unknown-target 404s, owner protections (403 for admin→owner, admin-promote-to-owner, admin-remove-owner), owner demotion of another owner proceeding to the RPC, and RPC failures surfacing only membership-safe messages (internal error detail asserted absent). The shared session fixture gained PostgREST `range()` and `count: 'exact'` support, both no-op-safe for existing users.

**Verification:** `bunx tsc --noEmit` clean; `bun test` 2,851 pass / 0 fail (18 new); `bun run lint` 0 errors (11 pre-existing warnings).

**Honest limitations.** The API still addresses members only by auth-user uuid (unchanged contract; the UI was the wrong side, so no API consumers break). The invite POST response body remains the raw RPC row (snake_case) — shape unchanged, not remapped in this slice. No browser check of the members page in this environment (no local Supabase/Redis); the identity contract is pinned by the route tests instead. Slice A2 (invitation lifecycle: revoke/expiry/resend), A3 (suspend/reactivate) and the audit slices are not started.

## Invitation lifecycle: expiry, resend, revoke (2026-11-18)

Work package: "Collaboration correctness & audit trail" — slice A2. Pending invitations (organization_members rows with status 'invited' and no user) previously lived forever: they could not be revoked through the API at all (every removal path matched on user_id, which pending rows do not have), never expired, and a delivery failure left only a re-invite that could loop on 503 when the provider had already created the auth user.

**Migration 0114** (`supabase/migrations/0114_invitation_lifecycle.sql`, wired SQL regression `0105_invitation_lifecycle.sql` into CI and the disposable-DB harness): `expires_at` on organization_members with a partial index for pending rows; `create_organization_invitation` stamps a 14-day expiry and re-arms it on re-invite; `activate_existing_organization_member` refuses expired pending rows ("Organization invitation has expired") and clears the expiry on activation; new `refresh_organization_invitation(p_org_id, p_actor_user_id, p_invite_id)` re-arms the clock (service-role-only grants; refuses non-pending rows and refuses admins on owner invitations); `handle_new_user` distinguishes expiry from absence: an expired invitation signs the person up UNBOUND (their own organization, the standard bootstrap) instead of raising — the offer is dead but the human is never locked out of signup — while a marker matching no pending invitation stays fail-closed exactly as 0021 designed. `expires_at` null (pre-policy rows) remains valid rather than retroactively expiring.

**API and service.** New `POST/DELETE /api/v1/organizations/members/invites` (owner/admin, org-scoped; OpenAPI regenerated, 137 paths / 200 operations). Resend re-arms the expiry through the bound RPC, then re-sends the provider email; when Supabase refuses a second invite because the auth user already exists (422), the service generates a fresh invite link (same signup bootstrap, which binds the pending row) and returns it once to the admin — the raw provider error never reaches the client, and plain delivery failures stay a generic 503. Revoke hard-deletes only pending, unclaimed rows in the caller's org; owner invitations can only be revoked by an owner (actor's live membership role re-checked in the service). New `InviteActionSchema` validates membership row ids (database-generated 'member-<uuid>' text, deliberately not bare-uuid validation).

**UI.** The members dashboard splits active members from pending invitations: a new Pending Invitations card shows email, role and expiry (red "Expired" past the deadline) with Resend and Revoke (confirm dialog); when a resend falls back to a hand-delivered link it is shown once in a copy-to-clipboard dialog. Owner-role invitations show disabled actions for non-owner admins (the API would refuse anyway). `OrgMember` gained `expiresAt`; the list mapping selects `expires_at`.

**Verification:** `bunx tsc --noEmit` clean; `bun test` 2,862 pass / 0 fail (11 new route tests in `176-org-invites-route.test.ts`: role gates, validation, RPC args for the clock refresh, the 422→generated-link fallback, generic 503 with no provider detail, 404s including cross-org rows, admin-refused-on-owner-invite, owner revokes owner invite, active members not addressable via the invites route, unsafe RPC error details asserted absent); `bun run lint` 0 errors (11 pre-existing warnings). The members route suite (175) still passes unchanged.

**Honest limitations.** Migration 0114 and SQL test 0105 have not been executed here (no Docker/Supabase CLI); CI runs them on the disposable database — in particular the auth.users insert exercise of handle_new_user (bind live / pass expired through unbound / unmatched marker fail-closed) runs only in CI. Expired invitations are not auto-deleted or swept; they display as expired and can be revoked or re-invited manually. The generated invite link is returned over the authenticated API to an owner/admin — equivalent trust to the invite-by-email power, but it transits the browser. The register page still does not merge an orphaned invitation for a user who signs up independently (that user gets their own organization; the pending row stays for revoke/re-invite).

## Member suspension: suspend/reactivate with access revocation (2026-11-18)

Work package: "Collaboration correctness & audit trail" — slice A3. The `suspended` member status existed in the schema since 0001 and both auth paths (JWT `extractAuthContext`, API tokens `verifyApiToken`) already require an active membership — but no code could ever set the status, so the seat was unusable. This slice makes suspension reachable and pins the access revocation.

**Migration 0115** (`supabase/migrations/0115_member_suspension.sql`, wired SQL regression `0106_member_suspension.sql` into CI and the disposable-DB harness): `set_organization_member_status(p_org_id, p_actor_user_id, p_user_id, p_status)` — service-role-only, actor-bound like the 0013 removal RPCs: the actor must be an active owner/admin of the same organization, self-status changes are refused, unknown members are refused, only an owner may change another owner's status, transitions are idempotent, and anything other than active/suspended is refused.

**API and service.** New `POST /api/v1/organizations/members/status` (owner/admin; body `{ userId, action: 'suspend' | 'reactivate' }`; OpenAPI regenerated, 138 paths / 201 operations) over `setMemberStatus` wrapping the RPC. Route refuses self-actions before touching the database; RPC failures surface only the membership-safe messages.

**UI.** Suspended members appear in the team table with a red Suspended badge; their dropdown offers Reactivate (plus Remove), while active members gain a Suspend action. Pending invitations remain a separate card (A2).

**Verification:** `bunx tsc --noEmit` clean; `bun test` 2,870 pass / 0 fail (8 new tests in `177-org-member-status-route.test.ts`: role gates, validation, self-refusal without an RPC call, suspend/reactivate RPC args, admin-refused-on-owner via the safe message, unsafe error detail asserted absent, and — through the real members route with genuine JWTs — suspended members refused authentication even on a read, in their own and in other organizations); `bun run lint` 0 errors (11 pre-existing warnings). One full-suite run observed 2 failures that were not reproducible across six subsequent complete runs (each ending 2,870 pass / 0 fail) — noted as an unconfirmed flake, no test was changed.

**Honest limitations.** Migration 0115 and SQL test 0106 have not been executed here (no Docker/Supabase CLI); CI runs them on the disposable database. Suspension revokes API access on the next request; in-flight executions started before suspension are not cancelled (consistent with removal semantics already in the platform). No browser check of the members page in this environment (no local Supabase/Redis); the contract is pinned by the route tests.

## Audit log reader: filterable list API and dashboard (2026-11-18)

Work package: "Collaboration correctness & audit trail" — slice B1. The tamper-evident trail (write side in audit-log.ts with per-org hash chaining) was write-only in product: the single read endpoint checked chain validity binary-style and no UI existed. "Who did what to whom" was not queryable at all.

**Service.** `src/services/audit-log-read.ts` — `readAuditLogPage(orgId, filters)` with exact-user, action-prefix (escaped `ilike`, `%`/`_`/`\` neutralized so a filter like `50%` cannot wildcard), resource type/id, and inclusive created_at date-range filters; newest first, paginated with an exact total. The sealed `metadata` column is deliberately never selected (it is envelope-encrypted at rest and the reader answers who/what/when/from-where); IP addresses are returned — the route is owner/admin-only, which is the standard audit-trail audience.

**API.** `GET /api/v1/organizations/{id}/audit` (owner/admin, own organization only — cross-org callers get 404 so existence is never confirmed; OpenAPI regenerated, 139 paths / 202 operations). Query validation via `AuditLogQuerySchema` (unparseable dates rejected), per-user route rate limit 30/min beside the global per-user limit, failures fail closed with generic messages.

**UI.** A new owner/admin-only Audit tab in Organization Settings: filter row (action prefix, member select built from the member list, resource type, from/to dates), results table (when, action in mono, resource type + id, actor resolved to the member's display name — 'System' for rows without a user — and IP), relative timestamps with the absolute time on hover, page navigation with totals, lazy first load on tab activation.

**Verification:** `bunx tsc --noEmit` clean; `bun test` 2,878 pass / 0 fail (8 new tests in `178-audit-read-route.test.ts`, driven against a capture builder that records the exact query construction: role/cross-org gates, org scoping always applied, newest-first ordering pinned, every documented filter asserted on the built query including `\`-escaping of a `50%` action filter, filter results actually filtered, sealed metadata asserted absent from the response JSON, unparseable date bounds rejected, rate limit generous enough for paging but bounded); `bun run lint` 0 errors (11 pre-existing warnings).

**Honest limitations.** The reader exposes the existing trail; it does not retroactively enrich past rows — collaboration mutations still land as coarse "METHOD /path" api_route rows until slice B2 adds structured domain events. The UI is not browser-checked here (no local Supabase/Redis); wiring is pinned by the route tests and the tab hides itself for non-admin roles via the same role flag the sidebar uses. GET requests are not audited (unchanged platform behavior — reading the audit log is not itself an audit event), and 403 denials are not audited.

## Collaboration WP grounding record: session restore, spec deltas, slice B2 scoping (2026-11-18)

The working session resumed against a fresh clone after another sandbox reset (the local working copy is ephemeral; recovery now snapshots to a persistent mount after every push). HEAD verified at `0a34961` with a clean tree; all three gates re-run on restored main: `bunx tsc --noEmit` clean, `bun test` 2,878 pass / 0 fail, `bun run lint` 0 errors (11 pre-existing warnings). The prior session had already delivered slices A1 (member identity contract, `cc76ee1`), A2 (invitation lifecycle, `d7149d6`), A3 (member suspension, `ffa8f8b`) and B1 (audit log reader, `0a34961`).

An owner-approved collaboration spec was drafted before the reset assuming a greenfield build (`organization_members` + four roles incl. viewer, invite tokens, a new `audit_events` table, per-member API keys). The grounding pass reconciled it with repository reality; deltas are recorded here and honored:

- **Roles.** Three tiers `owner/admin/member` have existed since migration 0001 with `role` check constraints, live-membership authorization in both auth paths (`verifyToken` derives role from membership, never JWT claims; `verifyApiToken` requires an active membership), the `requireOrgRole` helper beside per-route gates, and actor-bound membership RPCs (0010/0013/0021/0114/0115) that enforce owner-only escalation and the last-owner invariant. No `viewer` role is introduced.
- **Invites.** Full lifecycle existed and was completed by A2, including real provider email delivery and activation of existing users. The spec's "no email delivery" non-goal is superseded by existing behavior.
- **Member management.** Role change, removal, suspension and reactivation all exist with database-boundary guards; the spec's last-owner invariant is already enforced ("Organization must retain at least one active owner").
- **Audit storage.** The trail is `audit_logs` (0005) with per-org hash chaining (0096/0107) and envelope-encrypted metadata — not a new `audit_events` table. The reader (B1) is owner/admin-only, filterable and paginated. The spec's "audit failure fails the action" is superseded by platform convention: audit-write failures never fail the request (the generic middleware catches them; the writer falls back from chained to plain insert).
- **Per-member API keys.** `api_tokens` already carries `user_id`; creation stamps the creator (`POST /api/v1/api-tokens`), `verifyApiToken` resolves the owner's live membership so token actions attribute to that member, and revocation is owner/admin. The spec's per-member-key requirement is satisfied in substance.
- **Remaining gap — slice B2.** Collaboration and token mutations still land only as coarse `METHOD /path` `api_route` rows from the generic middleware write in `api-handler.ts`; verified there are zero structured `writeAuditLog` callsites in the organization-members, invites, status and api-tokens routes. Slice B2 adds structured, queryable events for: member invited / role changed / removed / suspended / reactivated, invitation resent / revoked, service token created / revoked — resource-typed and resource-id'd per the reader's filter contract, with the coarse `api_route` row suppressed on exactly those routes so each mutation keeps one audit row. No schema change is required (`audit_logs` already holds everything) and no OpenAPI change (response shapes untouched). Next free numbers if ever needed: migration 0116, SQL test 0107, TS test file 179.

**Honest limitations.** Nothing here claims real-environment behavior: no hosted Supabase exists by owner instruction, the settings UI is not browser-checked in this environment, and SQL-side behavior remains covered by the existing disposable-database suites (0105/0106) run in CI.

## Structured domain audit events: collaboration and service-token mutations (2026-11-18)

Work package: "Collaboration correctness & audit trail" — slice B2, the gap the B1 reader entry deferred: collaboration and service-token mutations were audited only as coarse `METHOD /path` `api_route` rows from the generic wrapper, which answered "which endpoint was hit" but not "what happened".

**Service.** `src/services/audit-domain-events.ts` — the action catalog (`member.invited`, `member.role_changed`, `member.removed`, `member.suspended`, `member.reactivated`, `invite.resent`, `invite.revoked`, `api_token.created`, `api_token.revoked`), snake_case-singular resource types (`member`, `invitation`, `api_token`), and `writeDomainAuditEvent(...)` routing through the existing tamper-evident writer (audit-log.ts → 0096/0107 per-org hash chain, envelope-encrypted metadata) with the platform failure convention: an audit-write failure is logged and never fails the mutation. `isDomainAuditedRoute` is the single suppression predicate.

**Routes.** All eight mutation paths instrumented on their success path: members POST/PATCH/DELETE, invites POST/DELETE, status POST, api-tokens POST, api-tokens [id] DELETE. `member.role_changed` metadata carries the from/to roles (read before the change); `member.invited` carries role + email (a pending invitation has no user id; its row id is the resource id); `api_token.created` carries name/scopes/expiry and NEVER the raw token. The generic wrapper (api-handler.ts) suppresses its coarse `api_route` row for exactly these paths, so every mutation keeps exactly one audit row; everything else is unchanged (denials still not audited, GETs still not audited).

**Verification:** `bunx tsc --noEmit` clean; `bun test` 2,893 pass / 0 fail (15 new tests in `179-audit-domain-events.test.ts`, driven against the real routes through the session fixture: exact single-row assertions per endpoint covering actor/target/resource-type/resource-id/metadata, coarse-row suppression, a token-leak assertion that the raw `fp_live_` token never appears in any audit payload, audit-failure resilience (the invitation still returns 201 with audit storage down), denial-not-audited, a real revoke (the pending row is actually deleted / the token row stamped), and the suppression predicate including the dynamic `[id]` path and the near-miss `/api/v1/api-tokens-other`); `bun run lint` 0 errors (11 pre-existing warnings). No migration needed (`audit_logs` already holds everything — 0116/0107 remain free), no OpenAPI change (response shapes untouched).

**Honest limitations.** Structured rows are not retroactive — events before this commit remain coarse `api_route` rows, and the reader's action filter makes the mix visible (e.g. filtering `member.` returns only rows from this slice onward). The suppression set is enforced by tests, not by the type system: a route added to `isDomainAuditedRoute` without emitting a structured event would silently lose its audit row — the predicate's doc comment warns about this and the tests pin every listed route. The `invite.resent` metadata deliberately excludes the invite link (credential-like). The settings UI is not browser-checked here (no local Supabase/Redis); the B1 reader already renders any action string. Nothing here is verified against a hosted environment (none exists by owner instruction).

## Canvas: explicit branch labels, completed-path styling; fresh full-suite pass on main (2026-11-18)

Two small canvas styling slices that landed after the audit work, recorded here because the master register's checkpoint predated them, followed by a fresh full quality-gate pass on the resulting checkpoint.

**Explicit branch labels** (`3a57649`, contract tests `1b8a8bd`): conditional edges on the Flight Path connector render explicit "True" and "False" labels for their branches, so branch meaning no longer depends on color alone. Changed files: `src/components/canvas/flow-edge.tsx`, `src/__tests__/162-canvas-flight-path-design.test.ts`.

**Completed-path styling** (`9723db0`, test `b513d5b`, contract re-pin `c9784cd`): edges marked as completed execution paths render visibly distinct (thicker stroke on the completed state); the selection-sync contract test was re-pinned to the updated stroke width so the two contracts cannot drift apart. Changed files: `src/components/canvas/flow-edge.tsx`, `src/__tests__/162-canvas-flight-path-design.test.ts`, `src/__tests__/81-canvas-selection-sync.test.ts`. Design progress was recorded in `docs/REMAINING_WORK_ALL_PHASES.md` at the time (`f263e0f`, `4a0bac1`); this entry is the implementation record in the master register.

**Fresh full quality-gate pass on `c9784cd` (this session):** `bunx tsc --noEmit` clean; `bun run lint` 0 errors (11 pre-existing warnings: 2 unused-variable warnings in `src/components/canvas/flow-edge.tsx`, 9 across `tests/load/*.js`); `bun test` 2,893 pass / 0 fail, 13,557 expect() calls across 270 files (19.05s). This is the first recorded full-suite pass on a checkpoint containing both canvas styling slices — the B2 entry's full-suite pass ran on `53b5d8c`, before them, and CI run #120 (2026-11-05) predates the collaboration slices entirely. `main` is synced with `origin/main` at `c9784cd` (remote queried with the owner's token; no credentials stored in the clone), and the offline recovery snapshot at `/home/sync/laylaflow-repo.tar` was refreshed to contain this checkpoint.

**Honest limitations.** The canvas changes are pinned by design-contract tests but are not browser-checked in this environment (no local Supabase/Redis for an authenticated runtime); the visual truth of the labels and the completed-path distinction is verified only by those tests. No hosted environment exists by owner instruction, so nothing here is claimed as real-environment behavior.

## CI/CD: Actions quota-exhaustion diagnosis and minute-saver repair (2026-11-18)

**Diagnosis (Actions API, token-authenticated).** The repository has 1,604 workflow runs; the last successful one is 42250347849 on 2026-11-06 (head `7e59965`). Every run since fails two to four seconds after start: all three jobs report `completed -> failure` with no logs, no executed steps, and the job log endpoint returns `BlobNotFound`. That is the account-level Actions rejection when the included monthly minutes for private repositories are exhausted and no payment method or spending limit allows overage — matching the register's recurring "CI is not running (GitHub billing)" notes. The billing API is not reachable with the repo-scoped token (404), so the account state cannot be verified programmatically from here.

**Waste sources found.** (1) `production-monitoring.yml` scheduled a health probe every five minutes — 288 attempted runs per day against a deployment that cannot exist by owner instruction (51 recorded attempts, all fail-fast). (2) `ci.yml` had no concurrency control: six pushes within five minutes on 2026-11-18 each spawned the full three-job matrix. (3) No dependency caching. (4) The quality job had no timeout cap (GitHub's default is 360 minutes per job if anything hangs).

**Repairs (`e070ac1`, workflow YAML only — no gate weakened).** Added a `concurrency` group (`ci-${{ github.ref }}`, cancel-in-progress) so superseded push runs stop burning minutes; added `paths-ignore` for `docs/**` and `**/*.md` on push and pull_request so documentation-only commits skip the matrix (their gates are still run locally per the register discipline); added a bun install cache (`~/.bun/install/cache`, keyed on `bun.lock`) to the quality and runtime-integration jobs; capped job time (`timeout-minutes: 40` quality, `60` release-readiness); de-scheduled the monitoring workflow to `workflow_dispatch` only, with a comment requiring an actually deployed environment before a schedule may return.

**Honest current state.** The quota block is still live: run 44313764393 (this repair commit) failed in two seconds with no jobs executed. Only the account owner can lift it, at github.com/settings/billing — wait for the monthly included-minutes reset, or add a payment method and set a spending limit above zero, or make the repository public (standard runners are free for public repositories; tradeoff is code visibility). Post-repair arithmetic: a full three-job run bills roughly 50–90 parallel minutes, so the 2,000-minute free monthly quota fits roughly 25–40 pushes per month, extended further by concurrency cancellation and the docs-only skip. The next non-documentation push after the billing fix is the proof point for the repaired pipeline.

**No CD.** By owner instruction there is no hosted Supabase and no deployment, so continuous delivery cannot exist; `release-readiness` remains a tag/dispatch-only gate that requires deployed E2E secrets and will stay skipped until both a deployment and those secrets exist.

## Licensing: view-only public source license (2026-11-18)

Before the owner may make the repository public (the zero-cost route to working CI), a restrictive source-available license was authored and wired in.

**LICENSE — LaylaFlow Public Source License v1.0.** Viewing/inspection-only grant limited to this GitHub repository; explicit prohibitions on copying/downloading/cloning outside GitHub, on running/executing/deploying for any purpose (commercial or not, local or hosted), on modification and derivative works, on competing-product and ML-training use, and on entitlement circumvention; GitHub-interface forks are declared viewing-only; contributors grant the copyright holder full rights to their contributions; automatic termination on breach with a deletion obligation; running LaylaFlow requires a separate written license; as-is without warranty with a liability cap.

**Wiring.** `package.json` gains `"license": "UNLICENSED"` (npm's convention for proprietary packages) plus a `licenseNotice` pointer; the README gains a License section summarizing the view-only terms and the licensing contact.

**Pre-publication secret scan.** No real credentials are tracked: every credential-pattern match in `src/`, `scripts/` and `docs/` is a redaction rule, a placeholder fixture, or a test asserting redaction; no key/certificate files are tracked; `.env.example` is the only environment-shaped file. The repository is clean to publish from a secrets standpoint.

**Honest limits.** A public repository is technically cloneable, and GitHub's Terms of Service grant other users the right to view and fork public repositories — the license makes unauthorized running and reuse contractually infringing, but it cannot technically prevent downloads; enforcement is legal, not technical. This is not legal advice; the owner may wish to have counsel review before relying on it commercially.

**CI note.** This commit touches `package.json`, so it triggers a CI run that will fail-fast until the Actions billing block is lifted (an expected red X on the checks tab).

## CI restored on a public repository: first real matrix failures and repairs (2026-11-18)

With the repository made public at the owner's decision (free Actions minutes for public repositories), run 44315731249 attempt 2 became the first CI execution since 2026-11-06. All three jobs failed; every failure was diagnosed from real job logs and repaired the same day.

**Failure 1 — quality, `node --check` (exit 1).** `scripts/e2e-smoke.mjs` declared `retriedExecutionId` (and `retriedStatus`) twice in the same module scope: the deterministic pure-node retry block and the later duplicate-retry-convergence block. No local gate parses `scripts/*.mjs` (tsc/lint/bun test never touch it), so CI's `node --check` is the only syntax gate for these files and caught what nothing else would. Fixed by renaming the second block's identifiers to `nestedRetryExecutionId`/`nestedRetryStatus`.

**Failure 2 — quality, `test:ai-pricing` (MODULE_NOT_FOUND).** The `.cjs` runtime test loads TypeScript sources via `ts.transpileModule` with an explicit mock map for `require`. `ai-budget.ts` gained `@/lib/sub-nodes` and `@/lib/plan-limits` imports on 2026-11-17 (Tool sub-nodes slice); the mock map did not cover them, so the transpiled `require('@/lib/sub-nodes')` fell through to plain node resolution and failed. Fixed by loading the real `src/lib/sub-nodes.ts` (type-only imports, dependency-free after transpile) and providing plan-limits stubs that throw loudly if ever exercised by this script.

**Failure 3 — database-integration AND runtime-integration (SQLSTATE P0001).** Migration 0113's tail self-verification tested `pg_get_constraintdef(oid) like '%unique%'`, but PostgreSQL formats constraint definitions in upper case ("UNIQUE (workflow_id, node_id)"), so the case-sensitive predicate never matched and the migration failed while applying itself — aborting `supabase db reset` in both jobs (runtime-integration's `supabase start` step bundles the reset). Fixed with `lower(...)` on both predicates.

**Failure 4 — quality, `verifyProduction` (latent; surfaced only after failures 1–2 were fixed).** The verifier demanded PRODUCTION.md contain the literal "migrations 0001 through 0099", while commit 0b8b3c8 had already reworded the doc to "(currently 0001 through 0112)"; dead CI let the two drift apart silently. The doc now states 0001 through 0115, and the check compares the documented upper bound against the actual highest migration number in `supabase/migrations/` so they cannot diverge again.

**Verification before push (node v24.22.3 — same version as the CI runner).** `node --check` clean on all three operational scripts; `verifyProduction` full pass; all six focused `test:*` scripts pass; `bunx tsc --noEmit` clean; `bun run lint` 0 errors (11 pre-existing warnings); `bun test` 2,893 pass / 0 fail. The disposable-database harness cannot run in this sandbox (no Docker), so the 0113 repair verifies in CI's real Postgres. A transient local "2 fail" during verification was resource contention from parallel suite runs, not a regression: the serial run is clean.

## CI verification campaign on a public repository: repairs, evidence, and where it stopped (2026-11-18)

With the repository public (owner decision), the repaired matrix executed for real for the first time since 2026-11-06. Across six verification rounds, `quality` went and stayed green; `database-integration` advanced through every previously-unexercised SQL test in sequence; `runtime-integration` got past server start and health into the authenticated E2E. Each failure was diagnosed from real job logs and fixed the same day. The campaign paused when the owner flipped the repository back to private mid-round: the last run (44332092908, commit `77da0ff`) fail-fasted at the account level (exhausted minutes, no logs), so its two latest repairs are pushed but not yet CI-verified.

**Verified green in CI.** `quality` in full (node --check on operational scripts, verifyProduction, lint, typecheck, six focused runtime test scripts, bun test, build) across runs 44322365485 → 44329660583.

**Database-integration repairs (each landed and re-verified until the next failure surfaced).** (1) `0069_agent_memories.sql` deleted an auth user whose active membership row still existed; the ON DELETE SET NULL FK trips `organization_members_status_user_consistency` (0022) — the fixture now removes the membership first, mirroring the real removal flow. (2) `0103_durable_delays.sql` and `0104_event_triggers.sql` called service-role-only RPCs as postgres; the guards read `auth.role()`, which inside SECURITY DEFINER functions sees the function owner, so the tests now set `request.jwt.claim.role = service_role` (the exact signal PostgREST provides in production; same pattern as 0072). (3) `0105_invitation_lifecycle.sql` expected `activate_existing_organization_member` to refuse an expired invitation before any user-account complaint, and its positive case bound a nonexistent user (an FK impossibility). The RPC now checks the pending invitation's expiry BEFORE the target profile lookup — expiry is a property of the invitation — and the fixture builds the activation target through the real auth bootstrap, then clears the seat exactly like the product's removal flow does (0010). (4) The refresh RPC's `p_invite_id` was `uuid` while membership ids are database-generated text (`member-<uuid>`) — the API's resend path could never have worked; the signature is now text everywhere (function, grants, contract assertions). (5) `0062_ai_model_policy.sql` exposed a real hardening gap: the function revoke was PUBLIC-only while the stack's default privileges grant EXECUTE directly to anon/authenticated (the sibling 0074/0079 pattern already revokes from all three); migration 0116 closes it append-only — **pushed, not yet CI-verified**.

**Runtime-integration diagnosis chain.** The authenticated E2E bootstrap (register, login, invite member) had never executed anywhere — it was authored after CI died. First real run: opaque 401s. The auth wrapper now logs the failure reason (never the token) — without this, server-side auth failures are undiagnosable. The logs then showed the JWKS fetch failing against local GoTrue, and after the first fix attempt, `"alg" not allowed` with the fallback active — meaning the local stack signs ES256 and does not serve the JWKS path the app probes. Fixes pushed: an HS256 shared-secret fallback for local stacks (secret exported from the pinned `jwt_secret` in config.toml because `status -o env` no longer emits it), CLI pinned to v2.122.1 (the v3.x line changed local GoTrue behavior), and two JWKS path probes — **the probe results and the correct final auth fix are still unverified**.

**Honest state.** Commit `77da0ff` contains all of the above; `quality` is proven green on its ancestors, but the database chain beyond 0062 (0043, 0063, 0064, 0075–0077, 0046 and the two shell harnesses) and the runtime auth fix await a runnable Actions account (public repository or a billing fix). Nothing is claimed production-ready; no hosted environment exists by owner instruction.

## CI verification round on the restored public repository: first full-matrix execution of HEAD (2026-11-18)

With the repository public again, run 44334248313 (workflow_dispatch on `d8f453f`) executed all three jobs for real. Every failure was a genuine, newly-surfaced condition, diagnosed from real logs:

**quality — the migration-range guard fired exactly as designed.** `verifyProduction` compared PRODUCTION.md's documented range ("0001 through 0115") against the actual highest migration (0116, landed in `77da0ff`) and refused to pass. The doc now states 0116; the guard worked, no code change needed.

**database-integration — the first execution of `test-agent-proposals-sql.sh` ever, and it exposed a real fixture-collapse bug, not a product bug.** All 7 failures were the two second-person guards (0086 reviewer rule, 0090 executor rule) never firing. Root cause: every new `auth.users` row fires `handle_new_user` (0010/0114), which bootstraps a personal organization AND an active owner membership for that user; `idx_org_members_one_active_user` (0022) allows only one active membership per user, so the harness's member fixtures (`('A', U1, 'admin', 'active')`) violated the unique index, and because the fixture ran with `ON_ERROR_STOP=0` and discarded output, the whole delete+insert rolled back silently — the guard functions then correctly found no other active owner/admin and approved/claimed. Every "pass" in the second-person blocks was vacuous. The harness now (1) clears bootstrap memberships in `reset()` before fixtures, (2) runs all member fixtures with `ON_ERROR_STOP=1` and aborts loudly on fixture failure, and (3) asserts both fixture state and the deployed function bodies contain the guards, so overload or staleness can never masquerade as guard silence again. No migration was needed: the guards themselves are correct.

**runtime-integration — the auth chain closed.** The probes returned `JWKS_JSON_STATUS=404` and `JWKS_PATH_STATUS=404`: the local stack (CLI v2.122.1 with the API-keys system, publishable/secret keys in `supabase status`) issues ES256 access tokens from generated signing keys and serves no JWKS endpoint at all. With the HS256 fallback active and the token ES256, jose rejected it with `"alg" not allowed` on the first authenticated call (`POST /api/v1/organizations/members`) — the HS256 fallback is architecturally dead for this stack generation, not merely misconfigured. The API now falls back to GoTrue token introspection (`GET /auth/v1/user` with the bearer token and the already-public anon key): the issuing authority validates algorithm, expiry and revocation in one step, the hosted JWKS path remains primary and unaffected. An introspection-endpoint probe (expect 401 = present) joins the workflow diagnostics.

**Verification before push:** `bash -n` clean on the harness; `bunx tsc --noEmit`, `bun run lint`, and the full `bun test` suite run before this commit was created; the database harness cannot execute in this sandbox (no Docker) — CI's disposable databases remain the only real execution environment for it, which is exactly what this campaign is for.

**Round 2 (`f0b46da`) results and round 3 fix.** quality and database-integration went GREEN — the migration-range doc fix holds and the proposals harness now passes with real (non-vacuous) fixtures, proving the 0086/0090 guards work. runtime-integration progressed past the entire authenticated bootstrap (the introspection fallback works: `USER_ENDPOINT_STATUS=401` confirms the endpoint exists, and no `alg`/401 errors remain) and failed 1,600 lines deeper, at a long-unexecuted section of `e2e-smoke.mjs` reading execution logs. The script read `response.data` as the rows array, but every paginated route in this API — logs included — returns `ok(paginatedResponse(...))`, i.e. `{ success, data: { data: rows, pagination } }` (the same script already used `data.data` for the projects list; the logs sites predate the convention). Eight log-read sites fixed to `.data.data`; no API change.

**Round 3 (`f470084`) result and round 4 fix.** quality and database-integration stayed green. runtime-integration got past the log-shape reads and failed on a real product entitlement: the nested-tree section keeps four workflows active concurrently (root + depth 1-3), exceeding the Free plan's 3-active-workflow cap — the 402 proves the entitlement enforcement works end-to-end in a live runtime. The section now lifts the org plan to enterprise via service role exactly at that point (earlier sections intentionally run under the Free cap), so the nesting behavior — not billing — is what the runtime job verifies.

**Round 4 (`43811db`) results and round 5 fix.** quality stayed green; the plan lift worked (the section passed the 402 point). database-integration hit an infrastructure flake — the runner refused to bind Inbucket's host port 54324 ("address already in use") after all 116 migrations applied cleanly; no code was involved. runtime-integration failed the concurrency observation: the assertion is strict (both depth-3 leaves must be `running` at the same instant — correct, because a 12s delay sleeps in-process below the 60s durable threshold and enterprise has no running ceiling), but the observation window was 12s TOTAL from the root start calls, which usually closed before three queue hops had even created the leaves. The window is now 60s at 500ms cadence; the assertion itself is unchanged.

**Round 5 (`229c4d3`) result and round 6 diagnostics.** quality and database-integration stayed green. The 60s window still never saw both leaves running — a 12s wall-clock extension cannot be the explanation, so the miss is structural. The failure path now dumps, at the moment of failure, both roots' statuses, the per-level chain status of each tree (d1/d2/d3 = running/pending/failed/absent), and the sampled leaf-status pairs, so the next round's error message states exactly which level of which tree stalls instead of a bare assertion miss.


### Flight Path canvas design continuation — 2026-11-18

- Added keyboard focus and accessible descriptions to workflow edges, with Enter/Space inspection and focus-visible contextual actions. Branch identity is retained in the selected edge toolbar. Source commit: `e8a60ad9fe3e0c1562095aca4018a5b4eb29033c`.
- Added source-contract assertions for keyboard interaction. Runtime tests and browser accessibility verification have not yet been executed.
- Smart obstacle-aware routing, crossing reduction, insertion affordance refinement, connector inspection expansion, and AI/subflow attachment polish remain outstanding. No saved workflow schema or execution semantics changed.

- Follow-up canvas interaction work: added keyboard-accessible edge focus/inspection and an idle connection-details panel (source/target IDs and node types, branch/default route, execution state). Commits: `e8a60ad9fe3e0c1562095aca4018a5b4eb29033c`, `b5d5f65502472d13e10d500055f98941b6f470fe`. Contract tests added; not executed in this environment.

- Adaptive connector clearance: Flight Path edges now calculate bounded smooth-step lane offsets from endpoint separation (18–44 flow pixels). This is spacing refinement, not yet obstacle-aware routing/crossing minimization. Source commits: `25b93fea`, `64c880ca`; contract coverage updated, runtime test execution pending.

**Round 7 (diagnostics) verdict: a ceiling-cache deadlock, not a queue bug.** The chain dump showed roots running, tree A's d1 running, tree A's d2 pending, tree B's d1 pending — the two trees' first claims had cached the Free ceiling of 3 (worker caches the per-org running ceiling for 60 seconds), and the late plan lift (right before the section) came too late: roots + tree A's d1 filled all three slots while waiting on children that can only claim after a slot frees. Permanent starvation inside the 60s cache window; the observation window closing at exactly that mark explains rounds 4-6 identically. The plan is now lifted at bootstrap, before any execution runs, so the first claim caches the unlimited ceiling; Free-plan limits remain covered by the plan-limits unit tests. The chain dump stays in the failure path.

**Round 8 (`7757b02`) results and round 9.** quality and database-integration green; runtime-integration got PAST the nested concurrency assertion — the bootstrap plan lift fixed the ceiling-cache deadlock, both depth-3 trees ran and the strict both-running observation held. The suite then failed one section later: the failed-child diagnostics check. The parent correctly reached `failed`, but whether its sub_workflow node row persisted the child reference, child terminal status and error message is unknown. The failure message now prints the node row (status + output JSON, truncated) so the next round reads the truth instead of guessing.

**Round 9 (`8079e9b`) diagnostic verdict — a real product bug fixed.** The parent's sub_workflow node row persisted `status=error, output={}`. The engine's `executeSubWorkflow` deliberately builds rich child-failure diagnostics (child execution reference, child terminal status, child error message) and its own comment promises they are preserved in the parent node output — but the centralized failure checkpoint hardcoded `p_output: {}`, erasing them at persistence for EVERY failed node. `fail_node_and_execution` (0017) stores whatever it receives, so the fix is the caller: the failure checkpoint now persists `result.output` when it is a plain object. The interruption paths (abort, serialization, size) intentionally keep `{}`. Replay safety is untouched (carried-step logic reads status/error, never failed-node output). Gates: tsc clean, lint 0 errors, bun test 2,893 pass / 0 fail.

**Round 10 (`aca7294`) results and round 11 fix.** The failure-diagnostics fix held: the failed-child section now passes and the suite moved one section deeper, where the per-user API rate limiter (100 requests/minute default) tripped a 429 on a workflow PUT — the E2E's execution-status polling is legitimately machine-rate. The runtime job now exports `RATE_LIMIT_PER_MIN=100000` for the suite only; production keeps the default and the limiter itself just proved it works end-to-end in a live runtime.

**Round 11 (`ad9df00`) results and round 12 fix.** The rate-limit ceiling held and the suite moved into the nested cancellation section. The repeat-cancel probe crashed the script: the first cancel succeeded, and the API correctly rejected the second with 400 "Only pending, running, interrupted, or waiting executions can be cancelled" — a precise, defined terminal-state contract, not a corruption. The probe now asserts the 400 explicitly on the repeat in both cancellation blocks; the state assertions (parent and child both end `cancelled`) remain the actual safety check. No API change.

**Round 12 (`007730d`) results and round 13 fix.** The cancellation probes passed; the suite reached the worker-restart recovery section and failed the reattach-diagnostic check. Diagnosis from the code path: recovery reattach leaves TWO sub_workflow node rows — the interrupted attempt marked `SUBWORKFLOW_PARENT_RECOVERY` by `reconcile_stale_execution` (0057/0108) with untouched empty output, and the reattached attempt that fails with the child's `WORKER_CRASH_DURING_NODE` diagnostics. The probe's `.find()` took the first row (empty output) instead of the final one. The probe now selects the last attempt and prints the row on mismatch. The recovery machinery itself — reattach, no duplicate child, fail-closed child — is correct by design and is asserted unchanged.

**Round 13 (`8e60eaa`) results and round 14 fix.** quality and database-integration green; the restart-recovery section PASSED — reattach, no duplicate child, fail-closed child all verified against a real worker kill. The suite then failed the depth-four probe: it searched the ROOT execution's logs for `SUBWORKFLOW_DEPTH`, but the rejection is written inside the depth-3 execution's logs where the fourth child would have been created; every outer level wraps its child's failure as `SUBWORKFLOW_FAILED`. The probe now walks the persisted parent chain to the depth-3 execution and asserts the original non-retryable code there. No product change.

- Canvas attachment links now have a shared violet identity, visible source/target markers, a selected-state halo and a wider hit target while remaining visually distinct from execution edges. Commits: `6249cd62`, `3b844c9a`; contract coverage: `8a5dcc8a`. Runtime verification pending.


### Canvas connector consistency — 2026-11-18

The latest Flight Path follow-up fixes the missing attachment-colour token import and makes the live drag line consume the same shared palette, corner radius, and adaptive lane-offset helper as persisted workflow edges. Contract coverage now guards these integration points. Commits: `a0fd9d2d`, `260380bd`, `a34860d6`. Runtime test execution remains pending; obstacle-aware routing/crossing minimization are not claimed complete.


### Obstruction-aware Flight Path clearance — 2026-11-18

The shared connector helper now detects intervening canvas nodes by projecting their centres onto the connection corridor and increases bounded lane clearance when obstacles are nearby. Both saved edges and the live drag preview consume the helper. Contract coverage added; runtime verification pending. This is not yet full obstacle-avoiding path generation or global crossing minimization. Commits: `0635db91`, `71853aed`, `a3ef0cac`, `476304e4`.


### Phase 2 — Sub-workflow cancellation failure visibility (2026-11-19)

- [x] Removed silent cancellation-error swallowing from the existing child-workflow timeout and parent-abort paths. Both paths now call one idempotent cancellation helper; failures are logged with parent execution ID, child execution ID, and cancellation reason.
- [x] If child cancellation is incomplete, the node result preserves the child execution reference and cancellation_pending state with retryable SUBWORKFLOW_CANCELLATION_INCOMPLETE diagnostics. Successful timeout cancellation records the child as cancelled.
- [x] Added focused source-contract regression coverage in src/__tests__/181-subworkflow-cancellation-propagation.test.ts.
- Changed files: src/services/execution-engine.ts, src/__tests__/181-subworkflow-cancellation-propagation.test.ts.
- Commits: 387dc738705fc3dbfc905a36fbdd32217562e372 (engine), bf053d61302d0354c328395faa6b5165ba5e4de6 (tests).
- Verification: both files were fetched back from main after commit. Tests are authored but not executed. No typecheck, lint, build, CI/CD runner, local/disposable database, hosted Supabase, migration, or deployment was run.
- Remaining: runtime proof of cancellation under child/descendant database failure, worker loss, and concurrent parent cancellation is still required. This is a targeted failure-visibility improvement, not completion of orchestration cancellation/timeout propagation or Phase 2.


### Phase 2 — DAG traversal cost under wide fan-out (2026-11-19)

- [x] Replaced repeated linear node searches in runtime scheduling/skip propagation with one node-ID map, giving constant-time node lookup after the index is built.
- [x] Replaced Array.shift() in both topological replay traversal and the live ready-node queue with advancing cursors. Newly-ready nodes continue to append to the same FIFO queue, preserving the existing deterministic order and fan-in readiness behavior while avoiding repeated array reindexing.
- [x] Added source-contract regression coverage in src/__tests__/182-dag-scheduler-complexity.test.ts.
- Changed files: src/services/execution-engine.ts, src/__tests__/182-dag-scheduler-complexity.test.ts.
- Commits: 79a7175afc8160cbb6689f33abdd65db287d69ad (engine), ccbfb4f8185af51930fcf58ba765dfb820625c7a (tests).
- Complexity: queue traversal and node lookup are now O(V + E) for the scheduler bookkeeping, excluding node execution/database work; previously repeated Array.shift() and nodes.find() could add quadratic behavior for wide graphs.
- Verification: changed source and test were committed; GitHub read-back is pending. Tests are authored but not executed. No build, typecheck, lint, CI/CD runner, database, or deployment was run.
- Scope boundary: this preserves FIFO sequential execution; it does not introduce parallel node execution. Parallel fan-out remains blocked on explicit context merge/conflict and side-effect ordering semantics.


### Phase 2 — Ambiguous failed-write retry protection (2026-11-19)

- [x] Closed a duplicate-side-effect gap in full-workflow retry safety. The retry policy previously blocked completed write nodes and explicit unknown-outcome codes, but could allow a failed node with generic TIMEOUT or EXECUTION_ERROR to replay even when an external provider may have committed the write before its response was lost.
- [x] Centralized the pure/read-only replay classification and now blocks full-workflow retry for ambiguous TIMEOUT/EXECUTION_ERROR records unless the node type/operation is explicitly proven safe (pure control/transform nodes or supported read-only operations). Completed-node behavior remains consistent.
- [x] Added regression cases for failed Gmail writes, HTTP POST, pure formula timeout, and HTTP GET timeout in src/__tests__/48-safe-node-retries.test.ts.
- Changed files: src/services/execution-retry-policy.ts, src/__tests__/48-safe-node-retries.test.ts.
- Commits: 9e429dd41372535d3afd58af6b5dfa13ebdd6848 (policy), 29d822a177960cdc7d20961a3e29fcdaee9101aa (tests).
- Verification: source/test commit created; read-back pending. Tests have not been executed. No typecheck, lint, build, CI/CD runner, database, or deployment was run.
- Safety behavior: ambiguous failed writes now return the existing 409 RETRY_MAY_DUPLICATE_SIDE_EFFECT path; operators must reconcile the provider outcome or use checkpoint resume where the execution's persisted outcome permits it. This does not claim exactly-once provider effects.


### Phase 2 — Resume/replay ambiguous write outcome consistency (2026-11-19)

- [x] Closed a recovery gap: failed node executions with generic TIMEOUT or EXECUTION_ERROR could previously pass the resume/full-replay/step-replay preflight even when a provider may have accepted a write before the response was lost.
- [x] Shared the explicit pure/read-only node classifier with resume preflight. Resume and both replay paths now load and decrypt the persisted node input as well as node type/status/error, then block ambiguous timeout/transport failures unless the operation is proven pure/read-only. Existing explicit unknown-outcome codes remain blocked.
- [x] Added regression coverage for timed-out Gmail writes, HTTP POST, formula timeouts, HTTP GET timeouts, and preflight input decoding in src/__tests__/137-resume-execution.test.ts.
- Changed files: src/services/execution-retry-policy.ts, src/services/execution-resume.ts, src/app/api/v1/executions/[id]/resume/route.ts, src/services/execution-engine.ts, src/__tests__/137-resume-execution.test.ts.
- Commits: 3bfe00a0142829a7251eb584503bcb1f753ef892 (shared classifier), 7fef5f50497a3e20c70ed0057f20cc9e4f21128b (resume policy), b04547478206347f1c3a7bdc3ba2c313bec12202 (resume input decode), 945e30c91b1eb5b7a2311220df5722417c3a400a (replay preflight), 4a8b73b827864911822b78c5b3f30c19abd63c52 and 9760fc22d7ba6f9ee5617fcc7736f6f6ef95e384 (tests).
- Safety behavior: ambiguous failed writes now return the existing 409 resume outcome-unknown path or the replay service's typed outcome-unknown error. Operators must reconcile the provider before continuing. This is at-least-once workflow execution with conservative duplicate-effect prevention, not a claim of exactly-once external provider execution.
- Verification: source and tests are committed; GitHub read-back pending. Tests have not been executed. No typecheck, lint, build, CI/CD runner, database, or deployment was run.


### Phase 2 — Concurrent sub-workflow child creation fencing (2026-11-19)

- [x] Closed a race where overlapping parent workers could both observe no existing child for the same (parent execution, parent node) and each create a nested execution, duplicating downstream side effects.
- [x] Child creation now supplies a deterministic trigger idempotency key derived from the parent execution ID and node ID. It uses the existing database unique index on (workflow_id, trigger_idempotency_key), request-hash conflict check, and unique-violation recovery path; concurrent attempts converge on the same child execution ID without a new migration.
- [x] Added regression contract coverage for the deterministic key and database uniqueness contract in src/__tests__/72-subworkflow-lookup-recovery.test.ts.
- Changed files: src/services/execution-engine.ts, src/__tests__/72-subworkflow-lookup-recovery.test.ts.
- Commits: c4f13e5e0cb56dc9de9f0e322ad18e5abd4ab4fb (engine), b9732c7be8a7cf65974c85ff12ad9729171d518a (tests).
- Verification: source/test committed; GitHub read-back pending. Tests have not been executed. No typecheck, lint, build, CI/CD runner, database, or deployment was run.
- Semantics: at-least-once worker delivery with idempotent child-execution creation. This does not guarantee exactly-once provider effects inside the child workflow.


### Phase 2 — Atomic node outcome and parent execution checkpoints (2026-11-19)

- [x] Fixed a partial-commit defect in both `checkpoint_node_success` and `fail_node_and_execution`: each RPC now locks and validates the parent execution row before touching the node row, preserving lease fencing through the transition.
- [x] If the parent state update unexpectedly affects no row after the node update, the RPC raises a serialization failure (`40001`) so PostgreSQL rolls back the entire function statement. Stale/wrong leases still return `false` before either row is modified.
- [x] Added disposable PostgreSQL regression coverage that deliberately rejects the parent update and asserts both success and failure node writes roll back; registered it in `scripts/test-disposable-db.mjs` and added static production-verifier guards.
- Changed files: `supabase/migrations/0119_atomic_execution_checkpoints.sql`, `supabase/tests/0119_atomic_execution_checkpoints.sql`, `scripts/test-disposable-db.mjs`, `scripts/verify-production.mjs`, `src/__tests__/184-checkpoint-atomicity.test.ts`.
- Commits: `71fc185c6e8dcaac46535a90d2fda3a2ecc21782` (migration), `1b6908ac8258552a8b054d8ac95ae0f5940ce210` (SQL regression), `02accfd26923264501d005af516fd2a87645862b` (disposable runner), `1c05af3fed4f80f93571fa3faf67297eed6b4372` (source-contract tests), `0cc3b7ee98c244052d92cf3f857aee65d352ad67` (production verifier).
- Verification: changed files fetched back from `main`; tests are authored but not executed. Migration has not been applied to a local or hosted database. No typecheck, lint, build, CI/CD runner, or deployment was run.
- Remaining: execute the registered disposable PostgreSQL regression and prove lease-reclaim concurrency against the actual database before marking checkpoint/recovery consistency complete.


### Phase 2 — Deterministic fan-out, descendant cancellation, and worker-loss recovery (2026-11-19)

**Deterministic fan-out/fan-in**
- [x] Added bounded parallel waves for contiguous, dependency-ready formula, condition, and merge nodes only. LAYLAFLOW_PURE_NODE_CONCURRENCY defaults to 4 and accepts 1–8.
- [x] The database starts the entire wave atomically under the current execution lease. A stale lease cannot leave a partially inserted wave.
- [x] Each sibling evaluates against the same immutable context snapshot. Results are checkpointed serially in lexical node-ID order; each node's namespaced output is preserved and flattened-key collisions have a deterministic last-writer rule.
- [x] Context-mutating set_variable/transform nodes, provider reads/writes, actions, waits, approvals, loops, and nested workflows remain sequential. No parallel external side effects are introduced.
- [x] If a wave fails, successful earlier results are checkpointed, later uncommitted siblings are closed with a safe-to-recompute outcome, and the failing node transitions the execution atomically to failed.

**Cancellation and timeout propagation**
- [x] Added cancel_execution_tree, a transactionally locked, depth-bounded recursive cancellation RPC. It returns the persisted tree, clears active leases, and prevents parent/child rows from being left half-cancelled.
- [x] Running node outcomes are retained as unknown; waiting node checkpoints are closed as not-started. The system does not claim that cancelling a worker undoes a provider-side effect.
- [x] Worker cancellation is signalled after the database transition commits. Timeout and cancelled-tree reconciliation retries transient failures and catches children inserted after the original parent cancellation.
- [x] Child queue delivery verifies that the parent is still running or recovering before the child can claim work.
- [x] Added execution-detail UI controls for cancelling active runs and retrying descendant cleanup on timed-out/cancelled runs.

**Checkpoint recovery and user-facing verification**
- [x] Extended reconcile_stale_execution: pure-node work interrupted before checkpoint commit is safely recomputed under the replacement lease; persisted sub-workflow children are reattached; any in-flight provider/action node keeps the existing fail-closed WORKER_CRASH_DURING_NODE outcome.
- [x] Execution History now surfaces overlapping deterministic fan-out waves and explains the stable fan-in order.
- [x] Added authenticated browser E2E scenarios that create and run a real two-formula fan-out from Canvas, inspect persisted outputs and the fan-out summary, then run a durable delay and cancel it through the execution-detail UI.
- Changed implementation files: src/services/execution-engine.ts, src/services/execution-parallel-policy.ts, src/services/execution-worker.ts, src/services/stuck-execution-cleanup.ts, src/app/api/v1/executions/[id]/cancel/route.ts, src/components/executions/execution-detail-page.tsx, supabase/migrations/0120_atomic_execution_tree_cancellation.sql, supabase/migrations/0121_atomic_parallel_node_start.sql, supabase/migrations/0122_safe_parallel_checkpoint_recovery.sql, scripts/e2e-browser.cjs, scripts/test-disposable-db.mjs, scripts/verify-production.mjs.
- Regression coverage: supabase/tests/0120_atomic_execution_tree_cancellation.sql, supabase/tests/0121_atomic_parallel_node_start.sql, supabase/tests/0122_safe_parallel_checkpoint_recovery.sql, src/__tests__/185-execution-parallel-policy.test.ts, src/__tests__/186-parallel-orchestration-contract.test.ts, src/__tests__/187-parallel-execution-history-ui.test.ts, and updated src/__tests__/65-subworkflow-queue-routing.test.ts.
- Key commits: c8d2b53b (parallel engine), 00d5244f (atomic wave start policy), c34cb1d2 / 51cf973c / a1548ea9 (atomic cancellation and late-child reconciliation), a783ad1d (tree cancellation service), c292b3c5 (cancelled-tree worker reconciliation), 44ce699b / 4fac7f1c (pure-node worker-loss recovery), e96eba9a (execution-detail cancellation UI), 715c43e2 / 957a4081 (fan-out history UI), 214e85dc (browser cancellation scenario), b4e31672 (production verifier guards), 2ef03639 / f07eb5c1 (Phase 2 plan updates).
- Verification boundary: all implementation, migration, regression-test, runner, verifier, browser E2E, and documentation files listed above were fetched back from main and checked. Unit/source-contract and disposable SQL tests are authored and registered but have not been executed. Browser E2E has been authored but not run. Migrations have not been applied to a local or hosted database. No typecheck, lint, build, CI/CD runner, or deployment was run.
- Semantics: at-least-once worker delivery remains. Pure local operations may be recomputed; ambiguous provider effects are never automatically replayed. Stable workflow output merging is deterministic, not exactly-once external execution.


### Phase 2 — Parent-lease-fenced sub-workflow child creation (2026-11-19)

- [x] Closed the remaining child-creation/cancellation race. Nested child creation now locks the parent execution, verifies the current parent lease, current node, and running node checkpoint, and inserts the child in that same transaction.
- [x] Parent tree cancellation now locks the root before enumerating descendants. It takes the same root lock as child creation, so either the child commits first and is included in cancellation, or cancellation commits first and child creation is rejected.
- [x] Existing deterministic idempotency key and request-hash conflict handling are preserved inside the transaction. The worker passes its current lease token into the child-creation service.
- [x] Added SQL regression coverage for first creation, same-key convergence, parent cancellation, and rejection of a late child; registered the test in the disposable database runner and production verifier.
- Changed files: src/services/execution-engine.ts, supabase/migrations/0120_atomic_execution_tree_cancellation.sql, supabase/migrations/0123_fenced_subworkflow_child_creation.sql, supabase/tests/0123_fenced_subworkflow_child_creation.sql, scripts/test-disposable-db.mjs, scripts/verify-production.mjs, src/__tests__/186-parallel-orchestration-contract.test.ts.
- Commits: ac5983d1 (fenced child RPC), a779ae68 (root-first cancellation lock), 30985eee and f55f5fce (engine integration), a369dadb (SQL regression), cd852ae5 (disposable runner), 44328935 (production verifier), 952cb12c (source-contract test).
- Verification: files fetched back from main. SQL and source tests are authored but not executed; migrations are not applied to a database. Browser E2E remains authored but unexecuted. CI/CD runner remains untouched.


### Phase 2 — Checkpoint lease validation follow-up (2026-11-19)

- [x] Tightened migration `0119_atomic_execution_checkpoints.sql` after comparing its RPC signatures and lease contract with the original migration: both success and failure checkpoint RPCs now reject a null worker lease and require exact equality with the parent and node lease tokens. This preserves the original fail-closed behavior while adding parent-row locking and atomic rollback.
- [x] Extended the disposable SQL regression to assert null-lease rejection for both RPCs, and extended `src/__tests__/184-checkpoint-atomicity.test.ts` to pin the non-null lease invariant.
- Commits: `ef023fcca3d5496cc07f07ccd6a9c04cb7116149` (migration), `18e571558a259444241e215d6f5f43b27e0a1067` (SQL regression), `de528d3481594979c5050551353a81b92c927d0f` (source contract).
- Verification: changed files fetched back from `main`; tests remain authored but unexecuted. No local database or browser runtime is available in this session. CI/CD remains untouched.


## Repository checkpoint — 2026-11-20 (webhook reliability and Shopify native registration)

- Webhook delivery history now exposes the latest retry execution deterministically; the workspace provides a manual retry action that calls the existing guarded execution retry API. Retry requests and safety blocks emit resource-scoped audit actions `execution.retry_queued` and `execution.retry_blocked`. The safety policy still blocks a from-start retry when completed or ambiguous nodes could repeat external side effects.
- Shopify native subscriptions now use the Admin GraphQL `webhookSubscriptionCreate` and `webhookSubscriptionDelete` mutations. The endpoint workspace accepts a project-scoped Shopify API credential (shop domain + Admin API access token), the Shopify app client secret for HMAC verification, and explicit topics. It also checks remote subscription state and can recreate subscriptions Shopify removed after repeated delivery failures; operators are warned to fix delivery errors before restoring. Each topic is registered individually (bounded to 20 per endpoint); remote IDs and the credential reference are stored on the webhook row. Shopify enforces topic-specific access scopes, which must be granted in the app configuration or Dev Dashboard. Remote registration is compensated if local persistence fails, and credential deletion is blocked while managed subscriptions exist.
- Migration `0129_shopify_managed_webhook_subscriptions.sql` adds the subscription-ID and credential-reference columns. `PRODUCTION.md` documents the topic-specific Shopify access scopes and migration dependency.
- Commits on `main`: retry audit/history `1642a90b`, `096b70d3`, `44624c3f`, `abb2d811`, `c661f056`, `4faa162a`; Shopify service/schema/API/UI/tests/docs include `fb9e27eb`, `9181b8c4`, `3c8e2a08`, `26d5a8d4`, `467a7da4`, `3240af39`, `c9b4abed`, `509d080a`, `f5813ffc`, `c7c04882`, `90662580`, `4a460b35`, `f0ae58da`, `6b9f6514`, `9b3d8750`, `05cdd2f8`, `3156cba3`, `dff3c3b5`, `f13c40a0`, `7bb3edbb`, `5154febd`, `09d9755f`, `12a4f114`, `3e28c27b`, `aa53c1d5`, `93cbb3a7`, `4dbd951a`, `96d4dfd0`, `22a97270`, `788c397d`, `dcdf91d5`, `bf5f1751`, `c73ae7b9`, `6611d440`, `1d5460b8`, `023c90f6`, `8837b294`, `f07ba6ca`, `9587aa0f`, `971bae46`, `153f61b5`, `c83bb431`, `61ccefbe`, `60c44a4c`, `af77baaa`, `b6824991`, `ee3bb67e`, `dc822754`, `6a119788`, `dcc411ce`, `724be34f`, `e027bcfd`, `740f2573`, `f7527110`, `ba8b1949`, `1f8ba4c7`, `22e379d9`.
- Source read-back confirms the UI/API/service/migration wiring. Tests are authored but have not been executed; TypeScript, build, browser E2E, PostgreSQL/RLS, live Shopify account tests, and deployment remain unverified. Supabase is inactive and migration 0129 has not been applied. Do not mark this slice production-certified until those gates pass.


## Repository checkpoint — 2026-11-20 (GitHub native webhook registration)

- GitHub repository hooks are now created through the GitHub REST API from the existing Webhook Triggers workspace. The UI captures a project-scoped bearer-token credential, repository owner/name, explicit event subscriptions, and the HMAC secret.
- The API persists the GitHub hook ID, repository identity, and credential reference. Failed local persistence triggers best-effort remote hook deletion. Endpoint deletion removes the GitHub hook first; credential deletion is blocked while managed hooks depend on it.
- Secret rotation updates the remote GitHub hook and encrypted LaylaFlow secret, with a compensating remote rollback if local persistence fails.
- The workspace can check remote hook state and restore a missing hook or drifted event/active/destination/secret configuration. Reconciliation actions are resource-scoped audit events.
- Migration `0130_github_managed_webhook_hooks.sql` adds the repository hook metadata. Tests and production static-verifier invariants are authored.
- Source read-back confirms the UI/API/service/migration wiring. The new tests have not been executed; TypeScript, build, authenticated GitHub API tests, PostgreSQL/RLS, browser E2E, and deployment remain unverified. Supabase is inactive and migration 0130 has not been applied.


## Repository checkpoint — 2026-11-20 (Telegram native bot webhooks)

- Telegram bot webhooks are registered through `setWebhook`, checked through `getWebhookInfo`, and removed through `deleteWebhook`. The workspace selects a project-scoped Telegram bot credential and explicit update types; LaylaFlow generates a cryptographically random Telegram `secret_token` and stores it encrypted.
- Inbound delivery verifies `X-Telegram-Bot-Api-Secret-Token` in constant time, resolves the update type from the payload, and deduplicates using Telegram's numeric `update_id`.
- Registration refuses to overwrite a bot webhook URL outside LaylaFlow. Endpoint deletion refuses to remove a webhook whose remote URL was changed externally. Restore is explicit and preserves pending updates.
- Migrations `0131_telegram_managed_webhook_credentials.sql` and `0132_telegram_unique_bot_identity.sql` add the credential reference and enforce one managed endpoint per Telegram bot identity, even when the same token is duplicated across credential records. The endpoint workspace includes Check Telegram, Restore Telegram webhook, and secret-token rotation.
- Tests and production static-verifier checks are authored. Source read-back confirms service/API/UI/migration wiring. Tests have not been executed; TypeScript, build, authenticated Telegram Bot API tests, PostgreSQL/RLS, browser E2E, and deployment remain unverified. Supabase is inactive and migration 0131 has not been applied.


## Repository checkpoint — 2026-11-20 (authenticated provider replay hardening)

- Found a replay-bypass risk: GitHub `X-GitHub-Delivery` and Shopify `X-Shopify-Webhook-Id` are not covered by their body HMAC signatures. Trusting those headers as the idempotency key allowed a replayed signed body to evade deduplication by changing only the header.
- Delivery identity now comes only from authenticated material: signed payload event IDs where available, Stripe event IDs, Telegram `update_id`, timestamped/body HMAC signatures, and verified GitHub/Shopify body signatures as deterministic fallback keys. Unsigned delivery headers are ignored.
- Added regression tests proving that changing GitHub or Shopify delivery headers cannot cause a second workflow execution for the same signed body. Updated the production source verifier to pin the authenticated-key contract and reject future use of those unsigned headers.
- Commits on `main`: `741bc541` (authenticated idempotency keys), `c2b8059f` (remove obsolete state), `4d4bd657` (GitHub/Shopify replay regression tests), `b6547b98` (production verifier), `7762c994` (update queue hardening test), `7ab83620` (Telegram update-ID replay regression), `08a81b65` (production verifier coverage), `93202551` (production replay documentation), `182bf1be` (checkpoint references), `9f431a0d` (generic sender signed-ID requirements).
- Tests have been authored but not executed; TypeScript/build/runtime and deployment checks remain unverified. Supabase remains inactive and untouched.


## Repository checkpoint — 2026-11-20 (provider event-filter trust boundary)

- GitHub `X-GitHub-Event` and Shopify `X-Shopify-Topic` are not included in the providers' body HMAC. The webhook handler no longer uses those unsigned headers to enforce local event filters.
- Selected GitHub events and Shopify topics remain configured at the provider through managed webhook registrations. The existing provider reconciliation actions detect and restore remote configuration drift.
- Stripe's signed payload `type`, Telegram's authenticated update body, and generic LaylaFlow signed payload event types retain local event filtering.
- The Webhook Triggers UI and `PRODUCTION.md` now explain this trust boundary. Regression coverage checks that mismatched GitHub/Shopify event headers do not discard valid signed payloads and that generic authenticated event filters still work.
- Commits on `main`: `10342630` (handler trust boundary), `f03d01cb` (workspace guidance), `f596692a` and `2d8f239f` (provider event-header tests), `1ac03fd5` (production documentation), `a42663b8` (audit finding), `3a68fcef` (production verifier), `c272ed6e` and `a305a86a` (static contract), `1320ee5a` and `142f72e6` (generic filter regression).
- Tests have been authored but not executed. TypeScript, build, runtime provider integrations, and deployment remain unverified. Supabase remains inactive and untouched.


## Repository checkpoint — 2026-11-21 (webhook delivery identity ledger)

- Added migration `0138_webhook_delivery_identity_ledger.sql`: each reserved provider delivery can store a SHA-256 fingerprint of its authenticated idempotency identity. The fingerprint is distinct from the raw reservation key.
- GitHub `X-GitHub-Delivery` and Shopify `X-Shopify-Webhook-Id` are stored separately as diagnostic-only metadata and marked `untrusted`. They remain excluded from idempotency and replay decisions.
- Delivery history now scopes both source executions and retry executions to the webhook's project. Retries continue to use `replay_of`, so the retry is shown beneath the original delivery rather than appearing as a new provider delivery.
- Webhook Triggers displays the authenticated identity fingerprint and labels any provider transport ID as unverified.
- Added regression coverage in `63-webhook-delivery-identity-ledger.test.ts` and a production static-verifier block. Source changes were read back; tests, TypeScript, PostgreSQL/RLS, build, browser E2E, provider integrations, and deployment have not been run. Supabase remains inactive; migration 0133 is unapplied.


## Repository checkpoint — 2026-11-21 (complete webhook retry lineage)

- Fixed the delivery-history blind spot where only a direct retry was shown. Nested retries now remain discoverable from the original provider delivery through the full `replay_of` ancestry graph.
- The history API traverses descendants using project-scoped queries, protects against cycles, and bounds traversal to 20 levels and 500 retry executions per response, batching parent IDs by 50. It marks truncated results.
- The Webhook Triggers UI renders retry depth, execution ID, timestamp, and status beneath the original provider delivery.
- Existing unique retry-request index and execution-engine conflict handling continue to deduplicate concurrent requests using the same retry key.
- Added `64-webhook-retry-lineage.test.ts` and production verifier coverage. Tests, TypeScript, build, database/RLS, browser E2E, and deployment have not been executed.


## Repository checkpoint — webhook delivery lifecycle reconciliation

- Added migration 0139 to persist `executions.source_webhook_id` for new provider-triggered executions and create a service-role-only, endpoint/project-scoped reconciliation RPC.
- The delivery history API now classifies accepted/queued, running, completed, failed, and ambiguous states; reports stale unattached reservations, missing executions, attached pending reservations, stale queued executions, status mismatches, and source-tagged executions missing ledger rows.
- The owner/admin workspace action repairs only attached pending reservations whose execution exists in the same project. Stale queued work and missing ledger identities remain review-only; no blind requeue or synthetic idempotency key is attempted.
- The existing full nested retry lineage remains present in the same workspace/API response.
- Added `src/__tests__/65-webhook-delivery-lifecycle.test.ts` and production source-contract checks.
- Migration 0139 is unapplied. No Supabase project was activated, no migration was run, and no TypeScript/test/build/browser/deployment verification was executed in this continuation. Source changes were committed directly to `main`; runtime certification remains open.


## Repository checkpoint — 2026-11-21 (webhook workspace health)

- Extended the existing Webhook Triggers list API to return the linked workflow's name, active state, and validity. Workflow metadata is fetched only for webhook workflow IDs and is constrained to the caller organization's project IDs; a failed status lookup fails the request rather than presenting stale/unknown health as healthy.
- The workspace now warns when an existing endpoint targets an inactive or invalid workflow, explaining that incoming deliveries are rejected until the workflow is active and valid. This closes the previously recorded Webhook Triggers inactive-workflow visibility gap without changing ingress or execution semantics.
- Corrected Telegram endpoint presentation so Telegram is labelled as Telegram rather than Generic HMAC, and included Telegram in the provider-managed endpoint grouping.
- Added src/__tests__/167-webhook-workflow-health.test.ts for organization-scoped workflow lookup, fail-closed API behavior, inactive/invalid UI warnings, and Telegram provider labelling.
- Commits on main: b88bd197 (API), 790e9f8f (workspace UI), 8177c36a (regression tests).
- Source changes were committed directly to main and are being read back. The new tests have NOT been executed; TypeScript, lint, production build, disposable PostgreSQL/Supabase integration, browser E2E, CI, and deployment have not been run in this session. No remote Supabase project or migration was touched.


## Repository checkpoint — 2026-11-21 (provider-specific webhook test events)

- Added the owner/admin-only `POST /api/v1/webhooks/:id/test-event` action. It checks endpoint access and active state, loads the signing secret only after authorization, decrypts stored secrets server-side, and never returns secret material.
- Test payloads are provider-specific and signed using the same wire formats as production ingress: timestamped LaylaFlow HMAC, Stripe `stripe-signature`, GitHub `X-Hub-Signature-256`, Shopify `X-Shopify-Hmac-Sha256`, and Telegram `X-Telegram-Bot-Api-Secret-Token`. Telegram's synthetic Update now uses the configured update type, including callback queries.
- The test API invokes the actual `handleIncomingWebhook` production handler. Therefore signature verification, authenticated event allowlists, workflow validation, execution creation, idempotency reservation, queue publication, and delivery-ledger recording are not bypassed. Accepted tests create ordinary webhook executions and delivery-history rows; rejected tests return the handler message and status without claiming an execution exists.
- Added a Send test event control to the existing Webhook Triggers workspace. The result panel shows provider/event, handler status, message, execution ID, current execution status, and whether the accepted delivery appears in history; the history is refreshed after each attempt.
- GitHub `X-GitHub-Event` and Shopify `X-Shopify-Topic` remain informational/untrusted at the local handler because neither header is covered by their body HMAC. Their event selection remains enforced by the managed provider subscriptions; test requests use the configured first event and do not weaken this security boundary.
- Added `src/__tests__/168-webhook-test-events.test.ts` and extended `src/__tests__/07-webhook-signature-401.test.ts` with real-handler Stripe signature/event-filter and Telegram secret-token/update-filter cases.
- Commits on `main`: `2bffe819` (test-event API), `b35df052` (workspace control/results), `86749b98` (test contracts), `351d2c80` (execution status display), `abda7ed9` (Telegram payload type alignment), `f8750ba1` (Telegram assertion), `6d8a1936` (real ingress provider/filter tests).
- Verification limitation: source files have been committed and are being read back; tests, TypeScript, lint, production build, browser E2E, disposable PostgreSQL/Supabase integration, CI, and deployment have not been executed in this session. No hosted Supabase project or migration was touched.


## LaylaFlow rebrand tracking — 2026-11-21

The public product identity has been changed to LaylaFlow in the active application surfaces and core package metadata. Compatibility aliases are in place for legacy AI environment variables, Prometheus metrics, SDK exports, workflow execution metadata and monitoring state. Persisted engine identifiers and historical records remain unchanged intentionally.

Verification remains open: latest GitHub Actions run for the brand-migration commit failed in runtime integration, database integration and quality jobs. Failure logs were unavailable through the connected GitHub interface. No production deployment, DNS cutover, or live database migration has occurred. Do not mark production readiness or brand migration complete until the listed verification gates pass.


## LaylaFlow migration update — 2026-11-21 (compatibility pass 2)

The second compatibility pass added LaylaFlow-prefixed outbound event headers while retaining all LaylaFlow-prefixed webhook headers, updated active AI policy error copy, updated active SDK/MCP/event/pricing documentation, and recorded the intentionally retained legacy persisted identifiers. New and old event headers are covered by source-contract assertions, but those assertions have not run because GitHub Actions jobs still terminate before a runner is assigned.

Latest source commit: `5eb022b81c5a52676d8f63c49a46f8fa9bfc3153`. Latest CI run: `44900175922`; quality, runtime integration and database integration all failed with `runner_id: 0`, no runner name and zero steps. No runtime command or test step executed. The docs-only follow-up is commit `36726778165bf06eb297061710c3141e3b933e7a`. Rebrand remains unverified; no Railway deployment, DNS change or live Supabase migration has been performed.


## LaylaFlow migration update — 2026-11-21 (compatibility pass 3)

Updated remaining active AI governance UI strings, export/invoice filenames, transient connector test identities, Git Sync's new-write user-agent and commit-message prefix, container hostname override, and E2E/browser fixture labels. Existing persisted/API field names and external formats were intentionally retained. The browser fixture was corrected to preserve the API's existing `laylaFlowCapabilities` field and catalog version after a source-only rename would have broken its mock contract.

Latest source commit: `95247310f0b2a025bae8440f4247acd8b449d19b`. Latest CI run `44900693213` again failed before runner assignment (zero steps; runner_id 0) for quality, runtime integration and database integration. No tests or build steps executed. The brand migration remains unverified; no Railway deployment, DNS change or live Supabase migration has been performed.


## Repository checkpoint — 2026-11-21 (LaylaFlow provider test-event parity)

- Continued in the renamed repository `jyinka66/laylaflow` on `main`; no changes were made to the former repository name.
- The production ingress now supports 14 signature-verifying provider types: LaylaFlow timestamped HMAC, Stripe, GitHub, Shopify, Telegram, Calendly, Typeform, Twilio, Razorpay, BigCommerce, Mailchimp, Klaviyo, Intercom, and Webflow. The test-event route previously generated valid signatures for only the original five.
- Expanded the test-event generator to build provider-specific payloads and native signature headers for all 14 providers. Twilio test signatures use the exact host, forwarded protocol, and webhook path that the production ingress verifier reconstructs. BigCommerce test events include its event-type header; Typeform emits the `form_response` shape; Telegram retains its configured update key and callback-query payload.
- Kept PayPal out of the supported test-provider list because the current production ingress has no PayPal signature verifier; a body event-type resolver alone is not sufficient to claim provider support.
- Expanded `src/__tests__/168-webhook-test-events.test.ts` with a verifier-parity matrix that builds a test request for each supported provider and passes its signature through the same production verifier functions. Added event resolver coverage for BigCommerce, Typeform, Twilio, GitHub, Shopify, Stripe, Telegram, and generic HMAC.
- Commits on `main`: `e440c20d` (provider test-event parity) and `5f9352f1` (provider signature regression matrix).
- Verification status: GitHub file read-back and commit creation are confirmed. The Bun test suite, TypeScript, lint, production build, disposable PostgreSQL/Supabase integration, browser E2E, CI runner execution, and deployment have NOT been run in this continuation. No hosted Supabase project or migration was touched. Do not mark this slice production-ready until those gates pass.


## Repository checkpoint — 2026-11-21 (BigCommerce event-filter trust boundary)

- Corrected BigCommerce event resolution: `X-BC-Event-Type` is not included in the body HMAC, so it is no longer used as the local event allowlist value. The resolver now reads the canonical `scope`, `event_type`, or `type` from the signed payload only.
- Updated generated BigCommerce test payloads to include the signed `scope` and added a regression assertion proving a forged header cannot override the signed body or supply an event type by itself.
- GitHub and Shopify retain their documented managed-subscription behavior: their unsigned transport event headers are not used as local authorization/filter boundaries.
- Commits on `main`: `4ca8842d` (signed-payload resolver), `522d04f7` (test payload), `45961606` (forged-header regression).
- Verification remains source read-back only. Automated tests, TypeScript, lint, build, runtime integration, browser E2E, CI runner execution, and deployment remain unexecuted; no hosted Supabase project or migration was touched.


## Repository checkpoint — 2026-11-21 (CI runner retry result)

- Inspected push-triggered GitHub Actions run `44914103901` for source commit `45961606b7b823a2de69c78d21779571f00187cc`.
- All three required jobs (`quality`, `database-integration`, and `runtime-integration`) failed before executing any step. GitHub reported `runner_id: 0`, an empty runner name, and `steps: []` for each job. Workflow log retrieval returned no log artifact.
- Retried the failed jobs once. Attempt 2 reproduced the same runner-allocation failure with zero steps; this is not a test/build result and does not establish whether the source passes.
- Release-readiness remained skipped. No TypeScript, lint, test, build, database, browser E2E, or deployment command ran in GitHub Actions.
- The implementation remains committed to `main`; verification is blocked by runner provisioning. No hosted Supabase project or migration was touched.


## Repository checkpoint — 2026-11-21 (provider event-filter matrix and latest CI)

- Extended the provider regression matrix to assert canonical event extraction for all 14 supported test providers, including the signed BigCommerce `scope` path.
- Source commit: `b45ea1a7b6a09f0ec2931b008c63497c4b44471f`.
- Push-triggered workflow runs `44914211104` (CI matrix) and `44914211175` (image workflow) both failed before runner allocation. Their jobs report `runner_id: 0` and zero steps; no test, typecheck, build, image build, or integration command executed.
- The earlier CI run `44914103901` was retried and reproduced the same zero-step runner failure on attempt 2.
- Current source and test changes are committed to `main`. Runtime verification and deployment remain blocked; no hosted Supabase project or migration was touched.


## Repository checkpoint — 2026-11-21 (recent Wave 6/7 polling-provider audit)

- Reviewed the recent Wave 6/7 provider commits on `main` (GitHub commit metadata attributes these commits to `jyinka66`; the metadata does not independently identify Z.ai as the authoring tool).
- Fixed a deterministic Webflow regression in `src/__tests__/206-event-trigger-providers-wave-67.test.ts`: the fixture had no `fieldData` while asserting a nested `fieldData` payload. The fixture now uses the actual Webflow CMS v2 shape (`id`, `createdOn`, `lastUpdated`, `isArchived`, `isDraft`, `fieldData`) and proves recursive removal of a nested `api_key`.
- Added a Segment baseline pagination regression test. It verifies that the Public API `pagination.next` cursor is followed across all pages before storing the full `seenIds` snapshot; this prevents existing destinations on later pages from being mistaken for newly connected destinations.
- Cross-checked Segment cursor pagination and Close event-log cursor/filter behavior against their current API documentation. Segment uses the documented `pagination.count` / `pagination.cursor` request and `pagination.next` response; Close retains its supported `object_type=lead`, `action=created`, first-page `date_updated__gte`, and cursor-only subsequent pages.
- Fixed Customer.io polling for EU workspaces by honoring the credential's whitelisted `region=eu` value and using `https://api-eu.customer.io`. Fixed the empty-baseline race by capturing `start_time` before the first request, so an audit entry created while that request is in flight is not skipped. Added a delayed-response regression test for both behaviors.
- Source/test commits: `fabcb522` (Webflow redaction fixture), `74737581` (Webflow CMS v2 fields), `493d6548` (Segment baseline pagination), `bae04063` (Customer.io EU and baseline watermark), and `1961e196` (Customer.io regression test).
- Verification: GitHub source read-back confirms the updated provider and test files. GitHub Actions runs for these recent commits continue to fail before any job step starts: runner ID is `0`, runner name is empty, and `steps=[]` for quality, database integration, runtime integration, and image jobs. This is runner provisioning failure, not a test result. Bun tests, TypeScript, lint, build, integration tests, and deployment remain unverified.
- No hosted Supabase project or remote migration was touched.


## Repository checkpoint — 2026-11-21 (Z.ai Wave 8 event-trigger baseline replay fix)

- Audited the Wave 8 event-trigger provider expansion from commit `5137431c` (author: LaylaFlow Build Agent; committer: Z User).
- Found a real first-poll regression across all ten providers added in that commit: their initial poll returned `{ events: [], nextCursor: { lastId: '' } }` without reading the provider. The next poll then treated the empty cursor as the start of the bounded result page and emitted pre-existing records as new workflow events. This contradicted the documented no-history-replay baseline and could execute workflows for old subscribers, conversations, messages, pages, deals, events, splits, projects, updates, and tickets.
- Added `getBaselineCursorId` to the shared provider helpers. Each affected provider now makes one bounded authenticated read on its initial poll, records the newest valid record ID as its watermark, and emits no event on that baseline pass. Subsequent polls start after that watermark. Numeric-ID providers use a precision-safe decimal-string maximum (without JavaScript Number rounding) to match their parser ordering.
- Applied the correction to Attentive, Front, Podium, Notion Databases, HubSpot Deals, PostHog, Split, Linear Projects, Monday Updates, and Freshdesk Tickets.
- Added `src/__tests__/223-zai-wave8-event-trigger-baseline.test.ts` with a baseline-then-new-event regression test for each of the ten providers.
- Commits on `main`: `97594f11` (shared watermark helper); `65538265`, `3764b0a3`, `46cedbe5` (Attentive, Front, Podium); `b2ed3116`, `87f38e45`, `690fa0e9`, `7ffc5b6b`, `23aa57ce`, `5f3dafa8`, `73ca585c` (remaining seven providers); `a600929c` (ten-provider regression tests).
- Verification status: source commits and test-file creation are confirmed by GitHub read-back. The new Bun tests, TypeScript, lint, build, runtime integration, browser E2E, and deployment have not yet been executed. Previous CI runs failed before runner allocation (`runner_id: 0`, zero steps); this does not indicate a source-code failure. No hosted Supabase project or migration was touched.


- Follow-up hardening: numeric watermark selection compares decimal strings instead of converting IDs to JavaScript numbers, preventing precision loss for large provider identifiers. Regression coverage includes IDs above Number.MAX_SAFE_INTEGER. Commit: `9088aa13` (helper) and `ca96f406` (large-ID test).


- Updated the ten provider header comments to describe the actual baseline snapshot behavior (bounded read, newest-ID watermark, zero emitted events); removed the stale claim that no API request occurs.
- Latest push-triggered CI runs for this fix (`44918365011` and `44918365038`) again failed before runner allocation: all quality/database/runtime jobs and the image job report `runner_id: 0`, zero steps. No source checks ran.
- The Wave 8 baseline replay fix is committed on `main`; test execution remains blocked by GitHub runner provisioning. No deployment or hosted Supabase operation was performed.


## Webhook reconciliation least-privilege hardening — 2026-11-23

- Live migration `0150_webhook_reconciliation_invoker_security.sql` changes `reconcile_webhook_delivery_for_endpoint(text,text,integer)` from `SECURITY DEFINER` to `SECURITY INVOKER`.
- The function remains service-role-only. Live verification confirms `anon` and `authenticated` cannot execute it, `service_role` can execute it and retains the required SELECT/UPDATE grants, and the function search path is pinned to `pg_catalog, public, pg_temp`.
- Supabase Security Advisor no longer reports this function; its two remaining authenticated-executable SECURITY DEFINER findings are the previously reviewed `is_org_member` and `match_knowledge_base` functions.
- Added SQL regression coverage at `supabase/tests/0150_webhook_reconciliation_invoker_security.sql`, Bun source-contract coverage at `src/__tests__/66-webhook-reconciliation-invoker-security.test.ts`, and production verifier assertions.
- Source commits: `a1bb2d1e` (migration), `6caf0512` (SQL test), `98d4e76c` (Bun test), `7b11fb88` (production verifier), followed by this documentation update.
- Runtime/Bun tests, TypeScript, full build, and CI have not been run in this environment; the migration itself was applied and verified against the live Supabase project.

- Updated the earlier migration 0139 SQL integration test to assert the final invoker mode and pinned search path after migration 0150; this prevents the older regression test from incorrectly demanding `SECURITY DEFINER`. Commit: `d5d67489`.


## Organization membership RLS helper hardening — 2026-11-23

- Live migration `0151_is_org_member_search_path_hardening.sql` keeps `is_org_member(text)` as `SECURITY DEFINER` for RLS policy evaluation, but pins its search path to `pg_catalog, public, pg_temp` and schema-qualifies `public.organization_members`.
- Added an adversarial SQL regression test that creates a forged temporary `organization_members` table, switches to `authenticated`, and verifies the RLS helper does not accept the forged membership.
- Live SQL test passed. The helper retains authenticated/service-role execution and denies anon. The separate knowledge-base RPC remains search-path pinned.
- Added Bun source-contract coverage and production verifier assertions.
- Source commits: `a9f85d64` (migration), `30bb6ad4` (SQL regression), `144c25ef` (Bun test), `7d8b749f` (production verifier).
- Full Bun suite, TypeScript, application build, and CI remain unverified here.


## Twilio inbound webhook compatibility — 2026-11-23

- Fixed Twilio's default `application/x-www-form-urlencoded` callbacks: ingress now validates the exact public request URL (including query string) and all sorted form parameters using HMAC-SHA1, rather than incorrectly signing `URL + rawBody`.
- Added Twilio JSON validation using the `bodySHA256` URL parameter and raw-body SHA-256 verification.
- Public ingress reconstructs the external URL from the forwarded scheme and original Host while preserving the path and query required by Twilio's signature.
- Form fields are normalized into workflow trigger data. Native Twilio inbound messages resolve to `message.received`; message, call, and recording status callbacks resolve to canonical status event names.
- Message/call/recording delivery identities now combine the provider resource SID and status, deduplicating retries without collapsing distinct status transitions.
- Updated the Webhook Triggers test-event action to emit native form-encoded Twilio samples through the production handler.
- Added signature, query tampering, JSON body hash, native event normalization, retry identity, and proxy URL regression coverage; extended the production verifier.
- Verified the implementation against Twilio's published [webhook security contract](https://www.twilio.com/docs/usage/webhooks/webhooks-security) and [incoming message webhook format](https://www.twilio.com/docs/messaging/guides/webhook-request).
- Source commits: `92c354f6`, `84c878b4`, `50f3bb86`, `31e08c98`, `313bfa5e`, `43a8ab2f`, `9942b7ba`, `e21bca94`, `b7b6ea27`, `79861bcb`, `353c6d20`, `d25ac75c`, `f0e7206d`, `1fb4ed82`, `8274c9df`.
- No database migration was required. Runtime tests, TypeScript, full application build, CI and deployment of this final revision remain pending.


## Mailchimp Marketing audience webhook compatibility — 2026-11-23

- Replaced the incorrect raw-body Base64 HMAC assumption with Mailchimp's documented timestamped HMAC-SHA256 contract: `t=<unix-seconds>,v1=<hex>`, signing `<timestamp>.<raw-body>`, with the same five-minute replay tolerance used by Stripe.
- Signature verification runs against the untouched request body before form decoding.
- Added URL-encoded form parsing with safe nested bracket-key expansion (e.g. `data[id]` → `data.id`), duplicate-field preservation, and prototype-pollution key rejection. JSON callbacks remain supported.
- Added deterministic retry identity from event type, `fired_at`, and contact identity; signed signature fallback remains available for payloads without those fields.
- Added the Mailchimp callback URL validation GET handshake. It responds with plain-text 200 only for an active Mailchimp endpoint, handles lookup failures as 503, and never starts a workflow.
- Updated the workspace test-event builder to emit native form-encoded payloads and timestamped signatures.
- Added signature freshness/tampering, native test event, callback GET, nested form parsing, and retry idempotency regression coverage; extended the production verifier.
- Contract reference: [Mailchimp Marketing webhook guide](https://mailchimp.com/developer/marketing/api-concepts/webhooks).
- Runtime tests, TypeScript, full application build, GitHub CI and final deployment remain unverified pending available runners.


## Klaviyo system webhook compatibility — 2026-11-23

- Replaced the incorrect raw-body Base64 HMAC assumption with Klaviyo's documented HMAC-SHA256/hex contract over the untouched request body followed by the exact `Klaviyo-Timestamp` header value; enforce a five-minute timestamp window.
- Require both timestamp and signature headers, and verify with a timing-safe hexadecimal comparison.
- Require the signed body's `meta.klaviyo_webhook_id` to match the `Klaviyo-Webhook-Id` header before processing.
- Validate the native batched payload structure and apply configured topic allowlists to individual batch entries, preserving matching events when a request contains multiple topics.
- Derive stable delivery identity from the webhook ID and sorted `external_id`/topic pairs so retries of the same batch do not trigger duplicate executions.
- Updated the workspace test-event builder to emit the native Klaviyo batch and headers; added signature freshness/tampering, batch metadata, topic normalization, and retry idempotency regression coverage.
- Contract reference: [Klaviyo system webhook guide](https://developers.klaviyo.com/en/docs/working_with_system_webhooks).
- Runtime tests, TypeScript, full application build, GitHub CI and final deployment remain unverified pending available runners.


## Intercom notification webhook compatibility — 2026-11-23

- Corrected the signature implementation from the incompatible GitHub-style `X-Hub-Signature-256: sha256=` contract to Intercom's documented `X-Hub-Signature: sha1=<hex>` HMAC-SHA1 over the raw JSON body.
- Ingress now reads the correct header and records the verified signature for deterministic fallback identity.
- Event normalization now resolves Intercom's signed `topic` field (e.g. `user.created`) rather than relying on generic `type`/ `event_type` fields.
- Updated test-event payloads to Intercom's native `notification_event` envelope with `id`, `topic`, `app_id`, and `data.item`.
- Added signature algorithm/header rejection, signed topic normalization, and notification-ID replay idempotency tests; extended the production verifier.
- Contract reference: [Intercom signed notifications](https://developers.intercom.com/docs/references/preview/webhooks/webhook-models).
- Runtime tests, TypeScript, full application build, GitHub CI and final deployment remain unverified pending available runners.


## Twilio repeated form parameter signature compatibility — 2026-11-23

- Matched Twilio's Node SDK request-signature algorithm for repeated form fields: parameter names are sorted case-sensitively, repeated values are deduplicated, then sorted and appended as key/value pairs.
- Removed the incorrect comma-joined duplicate-value representation, which could reject valid Twilio requests with multi-valued parameters.
- Added regression coverage for duplicate values, reordered values, duplicate elimination, rejection of the old comma-joined signature, and exact URL binding.
- Contract reference: [Twilio webhook security and validation](https://www.twilio.com/docs/usage/webhooks/webhooks-security) and [official Node SDK implementation](https://github.com/twilio/twilio-node/blob/main/src/webhooks/webhooks.ts).

## Typeform webhook signature and native payload — 2026-11-23

- Corrected Typeform signature verification to require the documented sha256= prefix before the Base64 HMAC-SHA256 digest; bare Base64 digests are rejected.
- Updated the Webhook Triggers test-event action to emit the exact Typeform signature header format and the native event_type: form_response payload envelope.
- Added signature prefix/algorithm/tamper checks and a replay regression test proving the signed event_id deduplicates repeated submissions.
- Contract reference: [Typeform secure webhooks](https://www.typeform.com/developers/webhooks/secure-your-webhooks/).

## Calendly webhook retry identity — 2026-11-23

- Confirmed the native invitee webhook envelope uses the signed event field for event normalization and contains the stable invitee resource URI at payload.uri.
- Removed the synthetic type alias from generated Calendly test events so the test exercises the same event field sent by Calendly.
- Calendly's signature timestamp is delivery-time metadata and can change on a retry, so the timestamped HMAC itself is not a stable retry key.
- Retain the verified signature for fallback identity and prefer event + payload.uri for native Calendly retries, keeping distinct event transitions separate.
- Added a replay regression test that re-signs the same invitee payload with a fresh timestamp and confirms only one workflow execution.
- Contract references: [Calendly webhook signatures](https://developer.calendly.com/api-docs/overview/webhooks/webhook-signatures) and [sample webhook payload](https://developer.calendly.com/api-docs/calendly-api/webhooks/get-sample-webhook-data).

## Razorpay native webhook event normalization — 2026-11-23

- Corrected event allowlist resolution to use Razorpay's signed event field from the native entity:event envelope.
- Updated the workspace test-event generator to emit native Razorpay webhook payloads instead of synthetic type / event_type aliases.
- Retain the verified raw-body HMAC as the retry identity. Although Razorpay documents x-razorpay-event-id as unique per event, it is outside the body signature and is not trusted as a deduplication boundary; changing it cannot bypass replay protection.
- Added native payload normalization, test-event signature parity, and replay tests proving altered unsigned event-ID headers do not trigger duplicate workflow executions.
- Contract references: [Razorpay webhook validation and idempotency](https://razorpay.com/docs/webhooks/validate-test/) and [Razorpay webhook payloads](https://razorpay.com/docs/webhooks/payments/).

## BigCommerce HTTPS webhook compatibility — 2026-11-23

- Replaced the unsupported custom `X-BC-Webhook-Signature` body-only hex HMAC with BigCommerce's documented Standard Webhooks contract.
- Verify `webhook-id`, Unix-seconds `webhook-timestamp`, and `webhook-signature` over the exact signed content `<id>.<timestamp>.<raw-body>`, using HMAC-SHA256 and versioned Base64 `v1` signatures.
- Enforce the Standard Webhooks five-minute replay window and compare signatures in constant time. The BigCommerce app client secret is the underlying HMAC key; the SDK's base64 secret serialization decodes to those same bytes.
- Use the authenticated `webhook-id` as the delivery ledger's idempotency key, so retries converge even if the payload hash is not unique.
- Updated the Webhook Triggers test-event generator to emit native Standard Webhooks headers; removed the invented BigCommerce signature and event-type headers.
- Added signature freshness, body/message-ID tampering, unsupported-version, test-event parity, replay deduplication, and forged-ID regression coverage; extended the production verifier to v73.
- Contract references: [BigCommerce HTTPS webhook security](https://docs.bigcommerce.com/developer/docs/integrations/webhooks/https) and [Standard Webhooks specification](https://github.com/standard-webhooks/standard-webhooks/blob/main/spec/standard-webhooks.md).
- Runtime tests, TypeScript, full application build, GitHub CI and final deployment remain unverified pending available runners.

## Webflow Data API webhook compatibility — 2026-11-23

- Replaced the incorrect raw-body-only HMAC with Webflow's documented timestamped SHA-256 contract: `HMAC(secret, <unix-ms-timestamp>:<raw-body>)`.
- Require the `x-webflow-timestamp` header, validate its 13-digit millisecond format and enforce a five-minute freshness window before accepting the signature.
- Normalize event allowlists from the signed `triggerType` field instead of relying on generic `type` or `event_type` values.
- Derive stable retry identity from the nested `payload.id` (form submission ID) before falling back to the verified signature.
- Updated test-event generation and added timestamp freshness/tampering, event normalization, and replay idempotency regression coverage; extended the production verifier.
- Dashboard-created legacy Webflow webhooks that omit signature headers remain unsupported in this signed-provider mode; API-created webhooks with a stored signing secret are required.
- Contract reference: [Webflow webhook signature documentation](https://developers.webflow.com/data/docs/working-with-webhooks/).
- Runtime tests, TypeScript, full application build, GitHub CI and final deployment remain unverified pending available runners.

## Twilio callback replay fallback — 2026-11-23

- Found that Twilio form and JSON signature verification succeeded, but the verified signature was not retained as the fallback idempotency identity.
- Callbacks with no recognized MessageSid, CallSid, RecordingSid, or event ID could therefore pass authentication without reserving a delivery-ledger key.
- Retain the verified Twilio signature for both form and JSON callbacks. Existing SID-plus-status identities remain preferred to keep distinct status transitions separate.
- Added a replay regression test using a valid Twilio JSON bodySHA256 URL with no native resource SID; repeated delivery resolves to the original execution.
- Extended the production verifier with both-transport and replay-test invariants.
- Full runtime tests and GitHub CI remain subject to runner availability; the Railway deployment of this change is still pending.

## PayPal managed webhook verification — 2026-11-23

- Added migrations 0152–0153 with the provider-issued PayPal webhook ID, project-scoped credential reference, and an explicit Live/Sandbox flag; both migrations were applied to the connected Supabase project and the metadata/index/default constraints were verified.
- The webhook workspace now creates PayPal endpoints from saved encrypted PayPal app credentials, lets the owner select Live or Sandbox, and records the returned webhook ID and environment. Provider registration is rolled back if local persistence fails.
- Ingress validates the PayPal transmission headers and five-minute timestamp window, allowlists official PayPal certificate hosts, and uses the official PayPal signature-verification API. No sender-controlled certificate URL is fetched by LaylaFlow.
- Event filtering uses the signed body `event_type`; replay idempotency uses the signed body event `id`, not the per-transmission header ID.
- Endpoint deletion removes the remote PayPal webhook first; credential deletion is blocked while managed endpoints reference it.
- The generic test-event button is intentionally hidden for PayPal because PayPal simulator mock webhook IDs are not accepted by the remote postback verification endpoint. Validate with a real PayPal Sandbox event.
- Authored negative-header, certificate-host allowlist, PayPal API SUCCESS-path, event normalization, Live/Sandbox selection, and SQL schema regression tests, plus production static-verifier invariants. Both live SQL schema tests passed. TypeScript/build/runtime tests and Railway deployment of this revision remain pending.
