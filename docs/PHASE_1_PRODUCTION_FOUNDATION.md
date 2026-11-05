# Phase 1 — Production foundation runbook

This runbook separates automated checks from checks that require real staging infrastructure and credentials.

## Automated checks on every main push

The CI workflow runs production contract verification, lint, TypeScript, focused AI accounting/request/retry tests, the full Bun test suite, production build, and a disposable Supabase database reset with every migration plus SQL concurrency/recovery assertions.

The deployed E2E gate is separate from disposable database tests. Configure these GitHub Actions repository secrets before expecting a deployed E2E pass:

- `E2E_BASE_URL`: HTTPS URL of the staging application.
- `E2E_EMAIL` and `E2E_PASSWORD`: primary staging owner/admin account.
- `E2E_SECOND_EMAIL` and `E2E_SECOND_PASSWORD`: a second active member of the same staging organization.
- `E2E_SUPABASE_URL` and `E2E_SUPABASE_ANON_KEY`: the same staging Supabase project used by the app.

The E2E run creates a temporary workflow, executes it, checks duplicate idempotency-key convergence and payload-conflict rejection, authenticates both members, verifies private Realtime presence and the same `desk-updated` broadcast used by the application, verifies cross-user persisted desk updates, and restores the second member's original desk position. It deletes the temporary workflow and any temporary project it created.

The release-readiness workflow-dispatch input and version-tag release gate require all seven E2E secrets. A missing secret must not be interpreted as a passed deployed E2E test. The separate Playwright browser run signs in as both users in isolated browser contexts, opens the actual Virtual Office UI in both sessions, waits for both Realtime subscriptions, changes the second user's presence to busy and back to online, and asserts that the first browser renders both live status transitions. Chromium is installed only when the staging E2E secrets are present.

## Phase 1 automated verification status

The latest main-branch CI run recorded in this report must be checked before release. The current verified baseline is commit `75f6bbb19d2622c95598cd77e2a52d91bc963aba`: quality and disposable database integration passed. The three deployed checks (production smoke, authenticated multi-user browser E2E, and the release-readiness job) were skipped because staging secrets and deployment configuration are not present.

AI budget enforcement inventory:
- Agent Playground reserves before the ReAct agent starts; the shared finalizer records model usage and provider request IDs.
- RAG query reserves before embedding and completion calls; both provider request IDs and usage are finalized together.
- Workflow generation, explanation, and execution debugging reserve before completion calls and finalize reported usage.
- Knowledge-base ingestion reserves before embedding requests and finalizes provider usage and request IDs.
- Workflow AI nodes reserve in the execution engine before node execution; the existing node executors do not create a second budget ledger.
- Metered AI integration operations reserve in `integration-manager.ts` before connector/inline provider execution; missing organization context fails closed.
- Custom connector AI-aware execution reserves before outbound request execution.
- Agent tool broker operations are limited to reviewed non-AI read operations; proposal execution performs approved external integration actions, not model inference.

This is a source-and-test inventory, not proof of real provider account billing. Continue to test provider paths against mocked transport and authenticated staging before claiming production verification.

Invoice SQL coverage includes idempotent duplicate import, signed credit adjustments, exact request matching, missing request IDs, and deliberately ambiguous request IDs. Ambiguous matches remain unallocated; the reconciliation must never guess a run.

## Production health monitoring

Configure these additional repository secrets:

- `APP_HEALTH_URL`: the deployed `/api/v1/health` URL.
- `ALERT_WEBHOOK_URL`: an HTTPS webhook that accepts JSON POST alerts.

The Production monitoring workflow probes health every five minutes. It alerts when the endpoint is unreachable, returns a non-2xx response, or reports a status other than `healthy`. The payload includes sanitized check names, status, and latency; it does not include credentials or query strings from the health URL.

A green monitoring workflow with missing secrets is **not** evidence that monitoring is active. Its configuration step emits a warning and skips the probe.

## Staging deployment and migrations

No staging Vercel project is currently linked to this repository in the connected Vercel team, and the connected Supabase project is currently reported as inactive. Therefore staging deployment and linked migration verification cannot be truthfully reported as completed from this environment.

Before running a staging migration:
1. Provision/activate a dedicated staging Supabase project; do not use production for this gate.
2. Configure a staging Vercel project connected to this repository and set its staging environment variables.
3. Configure a protected GitHub Actions `staging` environment and the staging Supabase/Vercel credentials.
4. Review the pending migration list and run a dry-run before applying migrations to staging.
5. Deploy the exact tested commit to staging, run the full deployed E2E suite, and retain migration/deployment evidence.
6. Only promote after the multi-user collaboration, workflow execution, idempotency, failure/recovery, and health-monitoring checks pass.

No live Supabase migration is performed by this runbook or by the normal main-branch CI workflow.
