# Phase 1 — Production foundation runbook

This runbook separates automated checks from checks that require real staging infrastructure, provider accounts, and credentials. Phase 1 is not complete until every release gate below has passed.

## Automated checks on every main push

The CI workflow runs production contract verification, lint, TypeScript, focused AI accounting/request/retry tests, the full Bun test suite, production build, and a disposable Supabase database reset with every migration plus SQL concurrency/recovery assertions.

The deployed E2E gate is separate from disposable database tests. Configure these GitHub Actions repository secrets before expecting a deployed E2E pass:

- `E2E_BASE_URL`: HTTPS URL of the staging application.
- `E2E_EMAIL` and `E2E_PASSWORD`: primary staging owner/admin account.
- `E2E_SECOND_EMAIL` and `E2E_SECOND_PASSWORD`: a second active member of the same staging organization.
- `E2E_SUPABASE_URL` and `E2E_SUPABASE_ANON_KEY`: the same staging Supabase project used by the app.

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

## Staging deployment and migrations

### Current bootstrap state (2026-11-05)

- Supabase restore API returned success for project `ikugfclxahxvjduowjbo`; latest status was `COMING_UP`, not yet `ACTIVE`.
- Project API URL is configured as `https://ikugfclxahxvjduowjbo.supabase.co`; a publishable/legacy anon key is available from Supabase. No server-side service-role key was retrieved or exposed.
- Supabase migration-history API returned an empty list. No remote migration has been applied.
- Vercel team `bamigboye-s-projects` is on Hobby and currently has no linked Git project for this repository.
- User confirmed this Supabase project is not yet live. Treat it as pre-launch staging/development only; never repurpose it as production without a separate explicit decision.



The FlowPilot Supabase project (`ikugfclxahxvjduowjbo`, `eu-west-1`) was confirmed as pre-launch/non-production by the user. A restore request succeeded, but the project still reported `COMING_UP` at the latest status check. The migration-history endpoint currently returns an empty list; no migrations have been applied. The connected Vercel Hobby team still has no Git-linked FlowPilot project. No staging deployment or linked migration verification can therefore be claimed.

Required sequence:
1. Restore of the existing pre-launch FlowPilot Supabase project was requested and accepted by the Supabase API; wait until project status is `ACTIVE` before database operations. Confirm the project is the intended non-production target. No migrations have been applied.
2. Connect a dedicated staging Vercel project to this repository and configure staging-only environment variables.
3. Configure a protected GitHub Actions `staging` environment and the staging Supabase/Vercel credentials. Do not put service-role credentials in browser variables.
4. Create two staging users in the same organization with distinct roles and verify membership/authorization.
5. Review pending migrations, take/verify a staging backup, run a migration dry-run, then apply migrations to staging only after explicit authorization.
6. Verify the migration ledger/schema state and application compatibility on the exact tested commit.
7. Run production smoke, authenticated multi-user browser E2E, real workflow execution, idempotency, retry/recovery, provider budget, and invoice reconciliation tests.
8. Verify monitoring and alert delivery; retain deployment, migration, test, and reconciliation evidence.

No production/live Supabase migration is performed by this runbook or by normal main-branch CI.

## Phase 1 exit checklist

- [x] Main-branch quality CI passes on commit `5cc8372e6a3f9b5c616899bd96f1a5678ab41285`.
- [x] Disposable Supabase migrations and SQL integration tests pass on that commit.
- [x] Invoice duplicate, credit, exact-match, missing-ID, and ambiguous-ID SQL cases are covered.
- [ ] Provision/restore and configure dedicated staging infrastructure.
- [ ] Configure the seven authenticated E2E secrets and two real staging users.
- [ ] Apply and verify migrations in staging after authorization.
- [ ] Production smoke passes against the deployed staging application.
- [ ] Authenticated two-user browser E2E passes.
- [ ] Real workflow collaboration, duplicate events, retries, interruptions, and recovery pass in staging.
- [ ] Every AI provider path is verified against shared budget reservation/finalization at runtime.
- [ ] Real provider invoice exports reconcile, including unallocated and ambiguous charges.
- [ ] Monitoring and alert delivery are verified.
- [ ] Publish the Phase 1 completion report.

**Phase 2 must not start until every Phase 1 exit item is complete.**
