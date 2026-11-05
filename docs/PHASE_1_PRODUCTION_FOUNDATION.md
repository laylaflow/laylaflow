# Phase 1 — Production foundation runbook

This runbook separates automated checks from checks that require real staging infrastructure, provider accounts, and credentials. Phase 1 is not complete until every release gate below has passed.

## Automated checks on every main push

The CI workflow runs production contract verification, lint, TypeScript, focused AI accounting/request/retry tests, the full Bun test suite, production build, and a disposable Supabase database reset with every migration plus SQL concurrency/recovery assertions.

The browser E2E gate is separate from disposable database tests. Until all five development phases are complete, run E2E against a local/disposable deployment. Do not create a Supabase account/project or configure hosted staging credentials during the phases. Hosted deployment secrets are a post-phase setup task.

- `E2E_BASE_URL`: HTTPS URL of the staging application.
- `E2E_EMAIL` and `E2E_PASSWORD`: primary staging owner/admin account.
- `E2E_SECOND_EMAIL` and `E2E_SECOND_PASSWORD`: a second active member of the same staging organization.
- `E2E_SUPABASE_URL` and `E2E_SUPABASE_ANON_KEY`: only needed after the user creates the FlowPilot Supabase project following completion of all five phases.

The E2E run creates a temporary workflow, executes it, checks duplicate idempotency-key convergence and payload-conflict rejection, authenticates both members, verifies private Realtime presence and the same `desk-updated` broadcast used by the application, verifies cross-user persisted desk updates, and restores the second member's original desk position. The separate Playwright browser run signs in as both users in isolated browser contexts, opens the actual Virtual Office UI in both sessions, waits for both Realtime subscriptions, changes the second user's presence to busy and back to online, and asserts that the first browser renders both live status transitions.

## Latest verified CI result — 2026-11-05

- **Commit:** `5cc8372e6a3f9b5c616899bd96f1a5678ab41285`
- **Workflow:** [CI run #120](https://github.com/jyinka66/flowpilot-automation/actions/runs/42112886753)
- **Quality job:** passed. Production verification, lint, TypeScript, focused AI pricing/invoice/money/request-body/retry/monitor tests, full Bun suite, and production build all passed.
- **Database integration job:** passed. Disposable local Supabase started, all migrations applied, invoice/stale-recovery/concurrent-lease SQL tests passed, and local Supabase stopped cleanly.
- **Release-readiness job:** skipped.
- **Production smoke:** skipped because staging deployment/secrets are not configured.
- **Authenticated multi-user browser E2E:** skipped because staging deployment/authentication secrets are not configured.
- **Live or staging Supabase migration:** not performed.

A passing quality and disposable-database run is not a production deployment or authenticated E2E pass. The failed earlier run #119 used the pre-correction invoice fixture; run #120 validates the corrected fixture.

## AI budget enforcement inventory

- Agent Playground reserves before the ReAct agent starts; the shared finalizer records model usage and provider request IDs.
- RAG query reserves before embedding and completion calls; both provider request IDs and usage are finalized together.
- Workflow generation, explanation, and execution debugging reserve before completion calls and finalize reported usage.
- Knowledge-base ingestion reserves before embedding requests and finalizes provider usage and request IDs.
- Workflow AI nodes reserve in the execution engine before node execution; existing node executors do not create a second budget ledger.
- Metered AI integration operations reserve in `integration-manager.ts` before connector/inline provider execution; missing organization context fails closed.
- Custom connector AI-aware execution reserves before outbound request execution.
- Agent tool broker operations are limited to reviewed non-AI read operations; proposal execution performs approved external integration actions, not model inference.

This is a source-and-test inventory, not proof of real provider account billing. Remaining verification must exercise each path using instrumented provider transports and staging credentials, assert reservation before outbound calls, and assert finalization on success, failure, timeout, and unknown provider outcome.

## Invoice reconciliation coverage and remaining verification

The invoice SQL coverage includes idempotent duplicate import, signed credit adjustments, exact request matching, missing request IDs, and deliberately ambiguous request IDs. Ambiguous matches remain unallocated; reconciliation must never guess a run.

Still required with real provider exports:
- Validate each supported provider's export format, currency, billing units, usage dimensions, invoice identifiers, and request-ID availability.
- Verify request-level matching and duplicate import idempotency against representative sanitized exports.
- Verify credits/refunds, taxes/fees, negotiated rates, cached/batch/flex/priority tiers, regional pricing, and third-party charges are either represented explicitly or left transparently unallocated.
- Verify ambiguous/missing identifiers do not get guessed into a run.
- Reconcile invoice totals to matched actual charges plus unallocated charges, and explain unmatched estimates without presenting estimates as billed actuals.

## Production health monitoring

Configure these repository secrets:
- `APP_HEALTH_URL`: deployed `/api/v1/health` URL.
- `ALERT_WEBHOOK_URL`: HTTPS webhook that accepts JSON POST alerts.

The Production monitoring workflow probes health every five minutes. It alerts when the endpoint is unreachable, returns a non-2xx response, or reports a status other than `healthy`. A green workflow with missing secrets is not evidence that monitoring is active; its configuration step warns and skips the probe.

Remaining monitoring verification: configure both secrets, execute a deliberate unhealthy probe in a safe staging window, verify alert delivery and recovery/noise behavior, and confirm the workflow is running on its schedule.

## Post-phase Supabase and deployment setup

No FlowPilot Supabase account/project has been created. The user explicitly requires all five development phases to be completed before creating the Supabase account/project. Do not restore, provision, connect, migrate, or use a remote Supabase project during Phases 1–5. The earlier connected Supabase project was not authorized as FlowPilot infrastructure and must not be treated as staging or production. No remote migrations have been applied as part of FlowPilot development.

Required sequence after all five phases are complete:
1. User creates the FlowPilot Supabase account/project.
2. Verify the project identity and region, configure secrets securely, and prepare a backup/restore strategy.
3. Review all accumulated migrations in order; run a dry-run against a fresh disposable database and inspect destructive operations.
4. Apply migrations to the newly created project only with explicit user authorization.
5. Verify migration ledger, schema, RLS, grants, triggers, RPCs, and application compatibility.
6. Configure the hosted application and worker deployment with required server-side secrets and queue infrastructure.
7. Create two test users and run authenticated multi-user E2E, production smoke, real workflow/retry/recovery, provider budget, invoice reconciliation, and monitoring checks.
8. Retain deployment, migration, test, and reconciliation evidence.

No production/live Supabase migration is performed by this runbook or by normal main-branch CI.

## Phase 1 exit checklist

- [x] Main-branch quality CI passes on commit `5cc8372e6a3f9b5c616899bd96f1a5678ab41285`.
- [x] Disposable Supabase migrations and SQL integration tests pass on that commit.
- [x] Invoice duplicate, credit, exact-match, missing-ID, and ambiguous-ID SQL cases are covered.
- [ ] Complete all five development phases before creating a Supabase account/project or hosted deployment.
- [ ] Complete authenticated two-user E2E against local/disposable infrastructure during development; configure hosted E2E secrets only after all phases and Supabase setup.
- [ ] After all phases, apply and verify migrations in the newly created Supabase project after explicit authorization.
- [ ] Production smoke passes after the post-phase hosted deployment is configured.
- [ ] Authenticated two-user browser E2E passes.
- [ ] Real workflow collaboration, duplicate events, retries, interruptions, and recovery pass in staging.
- [ ] Every AI provider path is verified against shared budget reservation/finalization at runtime.
- [ ] Real provider invoice exports reconcile, including unallocated and ambiguous charges.
- [ ] Monitoring and alert delivery are verified.
- [ ] Publish the Phase 1 completion report.

**Phase 2 must not start until every Phase 1 exit item is complete.**
