# Phase 1 — Production foundation runbook

This runbook defines the Phase 1 local/disposable release gate and separates it from hosted deployment checks. Phase 1 must pass its local runtime, browser, provider-budget, invoice-reconciliation, recovery, and monitoring checks before Phase 2 starts. Per the owner's infrastructure rule, no hosted Supabase project, Vercel deployment, remote migration, or hosted staging credentials may be created or used during Phases 1–5.

## Automated checks on every main push

The CI workflow runs production contract verification, lint, TypeScript, focused AI accounting/request/retry tests, the full Bun test suite, production build, and a disposable Supabase database reset with every migration plus SQL concurrency/recovery assertions.

The browser E2E gate is separate from disposable database tests. The runtime-integration CI job runs the application and worker against local Supabase and Redis, bootstraps two temporary authenticated users, and exercises workflow execution, duplicate idempotency, persisted shared office state, Realtime presence/broadcast, and two isolated browser sessions. It uses generated per-run credentials and local service keys only. Do not create a Supabase account/project or configure hosted staging credentials during the phases. Hosted deployment secrets are a post-phase setup task.

- The Phase 1 `runtime-integration` job generates temporary local E2E accounts and obtains `E2E_BASE_URL`, `E2E_SUPABASE_URL`, `E2E_SUPABASE_ANON_KEY`, and the service-role key from the disposable local stack. No repository secrets or hosted credentials are required for this job.
- `E2E_BASE_URL`, `E2E_EMAIL`, `E2E_PASSWORD`, `E2E_SECOND_EMAIL`, `E2E_SECOND_PASSWORD`, `E2E_SUPABASE_URL`, and `E2E_SUPABASE_ANON_KEY` in the optional `quality` job refer to a hosted staging deployment and are intentionally unset during Phases 1–5. Configure them only after all five phases and the user's LaylaFlow Supabase setup.

The E2E run creates a temporary workflow, executes it, checks duplicate idempotency-key convergence and payload-conflict rejection, authenticates both members, verifies private Realtime presence and the same `desk-updated` broadcast used by the application, verifies cross-user persisted desk updates, and restores the second member's original desk position. The separate Playwright browser run signs in as both users in isolated browser contexts, opens the actual Virtual Office UI in both sessions, waits for both Realtime subscriptions, changes the second user's presence to busy and back to online, and asserts that the first browser renders both live status transitions. It also creates a workflow through the dashboard, adds nodes from the real palette, exercises copy/paste and undo/redo, runs auto-layout, saves the workflow, reloads the app, reopens the workflow, and checks that the edited node graph is restored.

## Previous verified CI result — 2026-11-05

- **Commit:** `5cc8372e6a3f9b5c616899bd96f1a5678ab41285`
- **Workflow:** [CI run #120](https://github.com/jyinka66/flowpilot-automation/actions/runs/42112886753)
- **Quality job:** passed. Production verification, lint, TypeScript, focused AI pricing/invoice/money/request-body/retry/monitor tests, full Bun suite, and production build all passed.
- **Database integration job:** passed. Disposable local Supabase started, all migrations applied, invoice/stale-recovery/concurrent-lease SQL tests passed, and local Supabase stopped cleanly.
- **Release-readiness job:** skipped.
- **Production smoke:** skipped because staging deployment/secrets are not configured.
- **Authenticated multi-user browser E2E:** skipped because staging deployment/authentication secrets are not configured.
- **Live or staging Supabase migration:** not performed.

A passing quality and disposable-database run is not a production deployment or authenticated E2E pass. The failed earlier run #119 used the pre-correction invoice fixture; run #120 validates the corrected fixture.


## Local Phase 1 runtime verification

The local authenticated runtime gate is implemented in `.github/workflows/ci.yml` as `runtime-integration`.

- Starts a fresh disposable Supabase stack and applies every migration.
- Connects a Redis service so API rate limits and BullMQ queues use the same durable backend as the worker.
- Builds the production application and worker, then starts both against local Supabase/Redis.
- Waits for `/api/v1/health` to report `healthy` (environment, database, and Redis).
- Registers a temporary owner through the real auth route, invites a second user through the real organization-members API, sets the invited user's password through the disposable local Supabase admin API, and signs in through the real auth route.
- Runs the authenticated workflow smoke, including a three-level nested subworkflow chain that must complete and a fourth-level chain that must fail closed; then uses an instrumented local OpenAI-compatible provider through Agent Playground to verify budget reservation before outbound execution, actual usage/request-ID finalization, conservative reservation retention after provider failure, and denial before a provider call when the budget is exhausted; then verifies collaboration and runs the two-browser Virtual Office presence test with separate browser contexts.
- Prints application/worker logs on failure and stops the local Supabase stack.

The CI result is the evidence. A configured job or a successful YAML parse is not a pass. Any failed bootstrap, health probe, workflow, collaboration, or browser assertion keeps the Phase 1 gate open.

## AI budget enforcement inventory

- Agent Playground reserves before the ReAct agent starts; the shared finalizer records model usage and provider request IDs.
- RAG query reserves before embedding and completion calls; both provider request IDs and usage are finalized together.
- Workflow generation, explanation, and execution debugging reserve before completion calls and finalize reported usage.
- Knowledge-base ingestion reserves before embedding requests and finalizes provider usage and request IDs.
- Workflow AI nodes reserve in the execution engine before node execution; existing node executors do not create a second budget ledger.
- Metered AI integration operations reserve in `integration-manager.ts` before connector/inline provider execution; missing organization context fails closed.
- Custom connector AI-aware execution reserves before outbound request execution.
- Agent tool broker operations are limited to reviewed non-AI read operations; proposal execution performs approved external integration actions, not model inference.

This is a source-and-test inventory, not proof of real provider account billing. The local runtime job now exercises Agent Playground against an instrumented local provider for success, provider error, and budget denial. Remaining verification must exercise RAG embedding/completion, workflow AI nodes, generation, explanation, debugging, knowledge ingestion, metered integrations, and custom connector AI paths using instrumented transports; assert reservation before outbound calls and finalization/retention on success, failure, timeout, cancellation, and unknown provider outcome.

## Phase 1 implementation updates — 2026-11-06

The following implementation changes have been made on `main`; they are not described as runtime-passing until the disposable runtime/database tests execute successfully:

- Nested queue routing and execution startup reject malformed, fractional, out-of-range, or conflicting persisted nesting-depth markers.
- Workflow node outputs can no longer overwrite the reserved `__flowpilot_*` nesting metadata or original `triggerData`, including when rebuilding context from persisted successful checkpoints.
- Parent cancellation traverses persisted child execution relationships and requests cancellation of active descendants.
- Parent sub-workflow results now preserve child execution IDs, terminal status, failure message/code, and child execution context for diagnostics.
- Concurrent depth-three parent workflows, depth-four rejection, child failure propagation, and parent-to-child cancellation have runtime E2E assertions. The concurrent nesting scenario now holds each leaf in a twelve-second delay, verifies the persisted child depth markers 1–3, and requires both independent leaf executions to be running at the same time; it therefore detects serialized execution that merely completes eventually. Depth-four rejection is now required to persist a non-retryable `SUBWORKFLOW_DEPTH` diagnostic. The hard worker-restart E2E now fails rather than silently skipping when its runner-provided worker PID file is missing.
- A parent worker recovered while waiting on a persisted child now reattaches to that exact child instead of starting a duplicate child workflow. Migration `0057_subworkflow_parent_recovery.sql` only permits this recovery when every in-flight parent node is a sub-workflow node with a persisted child; provider/action nodes retain the conservative ambiguous-failure path. The disposable SQL test covers both cases.
- Explicit replay now requires a server-validated `confirmSideEffects: true` acknowledgement, and the UI warns that a new run can repeat messages, emails, and other external actions.
- Full-workflow retry now checks the persisted node status `success` (the actual status used by execution records) as well as legacy `completed`; a previously successful email, connector, sub-workflow, or mutating HTTP node blocks a from-start retry, while proven pure nodes and safe HTTP reads remain eligible.
- Canvas undo/redo now uses a shared bounded history implementation; regression tests cover complex node data, position, edge, variable, redo invalidation, and history limits.
- RAG query, workflow generation, workflow explanation, and execution diagnosis now pass the full reserved token amount into their failed-run finalizers. The shared budget finalizer and SQL ledger keep failed runs' actual usage unknown and continue counting the reservation, rather than fabricating actual usage.
- Local runtime E2E now routes RAG embedding/completion, workflow generation, explanation, execution diagnosis, knowledge-base ingestion, and workflow AI nodes through an instrumented loopback OpenAI-compatible server. It checks shared reservation records, actual usage, provider request IDs, provider failures, conservative reservation retention, and that budget exhaustion prevents outbound calls. The server-side test switch is enabled only by explicit environment configuration, rejects non-loopback destinations, and adds no local-provider option to the normal workflow node palette.
- Metered integration operations now retain the reserved amount when a successful provider response omits usage details, rather than finalizing the reservation at zero tokens.
- Health monitoring now persists alert state between monitor invocations and scheduled GitHub runs (restore/save cache), suppresses repeated alerts during a configurable cooldown, sends a recovery notification on the unhealthy-to-healthy transition, and redacts credential-like values from health diagnostic strings. Tests include a real local HTTP health endpoint, controlled webhook receiver, and separate monitor processes; HTTP is allowed only for explicit loopback test mode.

These changes still require execution of the Bun, lint/typecheck/build, disposable PostgreSQL, local runtime, and browser tests. No hosted Supabase or deployment has been used.

### Additional Phase 1 implementation work — 2026-11-06

- Canvas clipboard creation now caps the selected nodes before selecting edges, preventing a selection larger than 100 nodes from retaining edges to nodes omitted by the clipboard limit. The bounded clipboard builder is shared and has a regression test for dangling-edge prevention.
- Dashboard New Workflow now creates a persisted workflow in the selected/first project before opening Canvas. Previously it only opened an empty draft with no selected workflow ID, so save and run could not work. The store creation path has a regression test for selected ID, empty clean draft, and API persistence.
- Replay confirmation is enforced by the execution service itself, not only by the HTTP route. A caller cannot invoke the replay service without explicitly passing `confirmSideEffects: true`; the runtime smoke now checks that unconfirmed replay is rejected and confirmed replay creates a distinct completed run. The replay runtime assertion also compares the persisted branch decision, selected step, and skipped-step reason with the original run. Read-only inspection is checked against a completed AI execution by asserting no provider-call increase and no change to its successful node checkpoint.
- Nested cancellation is idempotent and can repair a partially cancelled tree: repeated cancellation reopens already-cancelled parent/child records to find still-active descendants, including children that were already marked cancelled. Runtime E2E repeats parent cancellation. Runtime E2E also cancels a child directly while its parent waits, repeats the child cancellation, and asserts that the parent records the child's cancelled result.
- Runtime E2E now hard-kills the local worker while a parent waits on a persisted child, starts a fresh worker, verifies that the parent reattaches to the same child, and confirms that the child's interrupted in-flight node is marked outcome-unknown/failed rather than executed twice. It asserts that exactly one child execution exists.
- RAG runtime assertions now require both embedding and completion provider request IDs.
- Managed OpenAI integrations now preserve request IDs from response IDs and `x-request-id` headers. The explicit local test-provider configuration is loopback-validated and supports instrumented chat-completion and embedding integration calls. Integration budget exhaustion and unavailable budget states now return appropriate 403/503 API responses instead of a generic 500.
- Custom-connector AI requests can use the explicitly configured loopback AI endpoint only when the connector base and resolved operation remain within that exact configured origin/path. The runtime E2E fixture is inserted only into disposable local Supabase; public connector creation continues to reject private/loopback endpoints. Success, provider-outcome-unknown failure, and budget-exhaustion/no-outbound-call scenarios are included.
- The local runtime E2E now covers Agent Playground, RAG embedding + completion, all three workflow AI node types (`ai_agent`, `openai_completion`, and `rag_query`), workflow generation, explanation, execution diagnosis, knowledge-base ingestion, managed OpenAI chat and embedding integrations, and custom-connector AI execution. It asserts conservative reservations for ambiguous provider failures and verifies that budget exhaustion prevents provider calls across these paths. The local provider receiver also queries the durable reservation ledger at request arrival and fails the E2E if any outbound request arrives without an already-created reservation.
- The runtime-integration job now executes the controlled local health/alert delivery, cooldown suppression, and recovery test suite.

These are implementation and test additions, not test-pass claims. The local runtime, browser, full test suite, lint/typecheck/build, and disposable database checks must execute successfully before their respective requirements are marked passed.

- **Invoice parser regression correction (2026-11-06):** corrected extended billing-dimension fixtures to use actual CSV row delimiters; the prior fixtures encoded literal backslash-n text and therefore did not exercise the intended separate invoice rows. Added a regression for empty dimension keys and aligned the SQL import validator to reject empty keys too. Commits: `b6a9cbd`, `0dae61a`, `87a944e`, `92d68ad`.
- **Worker shutdown ownership (2026-11-06):** removed duplicate signal-handler registration between the worker entrypoint and queue manager. The worker entrypoint now owns graceful shutdown, stops the stuck-execution cleanup timer, closes the queue manager once, and memoizes the shutdown promise so repeated SIGTERM/SIGINT cannot race multiple close operations. Commit: `bc1beef`.


## Invoice reconciliation coverage and remaining verification

The invoice SQL coverage includes idempotent duplicate import, signed credit adjustments, exact request matching, missing request IDs, and deliberately ambiguous request IDs. Ambiguous matches remain unallocated; reconciliation must never guess a run.

The normalized invoice import now also retains explicit billing category (`usage`, `credit`, `refund`, `tax`, `fee`, `adjustment`, `discount`), region, tier, rate type, description, and bounded provider-specific primitive dimensions. These fields participate in duplicate-import conflict checks. This is a schema/parser foundation—not proof that any provider-native export is correctly mapped. Sanitized representative exports are still required to validate provider-specific columns, pricing tiers, and reconciliation totals.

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

Phase 1 local monitoring verification uses a controlled local HTTP health endpoint and local webhook receiver to prove healthy/unhealthy transitions, alert delivery, recovery notifications, cooldown suppression, and payload redaction. The loopback HTTP exception is explicit and is not enabled for normal HTTPS monitoring. Hosted APP_HEALTH_URL and ALERT_WEBHOOK_URL secrets and scheduled monitoring against a deployed service are post-phase deployment checks; do not configure them during Phases 1–5.

## Post-phase Supabase and deployment setup

No LaylaFlow Supabase account/project has been created. The user explicitly requires all five development phases to be completed before creating the Supabase account/project. Do not restore, provision, connect, migrate, or use a remote Supabase project during Phases 1–5. The earlier connected Supabase project was not authorized as LaylaFlow infrastructure and must not be treated as staging or production. No remote migrations have been applied as part of LaylaFlow development.

Required sequence after all five phases are complete:
1. User creates the LaylaFlow Supabase account/project.
2. Verify the project identity and region, configure secrets securely, and prepare a backup/restore strategy.
3. Review all accumulated migrations in order; run a dry-run against a fresh disposable database and inspect destructive operations.
4. Apply migrations to the newly created project only with explicit user authorization.
5. Verify migration ledger, schema, RLS, grants, triggers, RPCs, and application compatibility.
6. Configure the hosted application and worker deployment with required server-side secrets and queue infrastructure.
7. Create two test users and run authenticated multi-user E2E, production smoke, real workflow/retry/recovery, provider budget, invoice reconciliation, and monitoring checks.
8. Retain deployment, migration, test, and reconciliation evidence.

No production/live Supabase migration is performed by this runbook or by normal main-branch CI.

## Phase 1 exit checklist

- [x] Main-branch quality CI and disposable Supabase SQL coverage have previously passed (run #120); the new depth-hardening and local runtime gate must pass on the current release candidate.
- [x] Invoice duplicate, credit, exact-match, missing-ID, and ambiguous-ID SQL cases are covered.
- [ ] Latest main CI quality, database-integration, and runtime-integration jobs pass on the same commit.
- [ ] Local authenticated two-user API E2E passes, including registration/invitation, workflow execution, duplicate idempotency, persisted cross-user changes, and Realtime presence/broadcast.
- [ ] Two-browser Virtual Office E2E passes using isolated authenticated browser contexts.
- [ ] Local production-like smoke passes for auth/session, health, API, Redis/queue, worker execution, failure responses, and recovery.
- [ ] Nested subworkflow depth, queue routing, concurrency, failure, cancellation, and recovery pass local runtime/integration tests.
- [ ] Every AI provider execution path is verified with instrumented local transports: reservation before outbound calls and finalization for success, provider error, timeout, cancellation, and unknown outcome.
- [ ] Representative sanitized real provider invoice exports reconcile at request level, with duplicate import, credits/refunds, pricing tiers, fees, missing/ambiguous IDs, and unallocated charges accounted for. Estimates remain distinct from actual billed amounts.
- [ ] Local monitoring tests prove health transitions, alert delivery, recovery/noise behavior, and alert payload redaction.
- [ ] Publish the Phase 1 completion report with exact CI run links, runtime/browser artifacts, provider reconciliation totals, and remaining external prerequisites.

Hosted Supabase provisioning, remote migrations, hosted staging/production smoke, and deployed multi-user tests are explicitly post-phase deployment gates after all five development phases and user-created infrastructure. They are not performed or required as a prerequisite to starting Phase 2.

**Phase 2 must not start until every Phase 1 local/disposable exit item above is complete.**

**Pricing catalog correction (2026-11-06):** official Anthropic pricing lists Claude Sonnet 5.5 cache reads at $0.10/MTok and Claude Opus 5.5 cache reads at $0.20/MTok. Corrected the prior doubled rates, advanced the version to `flowpilot-usd-standard-2026-11-06-v4`, updated the review date, and added exact-cost regressions for both models. Source: https://platform.claude.com/docs/en/about-claude/pricing. The standard-rate estimator still excludes invoice-specific negotiated, regional, and processing-tier charges.

- **Worker restart harness correction (2026-11-06):** the runtime job records the PID of `bun run worker`, which may be a package-script wrapper rather than the process executing `src/worker.ts`. The restart E2E now discovers and terminates the complete descendant process tree deepest-first, then starts the replacement worker directly with `bun src/worker.ts` and records that actual PID. Added a pure process-tree traversal helper, deterministic tests for nested/sibling/unrelated processes, and TypeScript declarations. This prevents an orphaned original worker from consuming the same queue concurrently with the replacement. Commits: `1d61ef8`, `182509e`, `d1c61b3`, `5e48eea`, `e53eb47`, `89d44b4`, `f96a6f3`.

- **Invoice timestamp validation (2026-11-06):** the normalized CSV parser now rejects year zero and timezone offsets beyond the supported ISO-8601 maximum (`+14:00`/`-14:00`) before sending data to PostgreSQL. Added regressions for year zero, `+14:01`, and the valid `+14:00` boundary. This prevents malformed timestamps from passing JavaScript validation only to fail during database casting. Commits: `dcc6989`, `61706cc`, `a898d25`.
- The worker process-tree shutdown helper also recognizes zombie/exited Linux process states as stopped, avoiding false timeouts while a killed orphan awaits reaping (`148d59f`).


## Additional Phase 1 implementation — 2026-11-07

- Hardened normalized invoice import identity validation at both boundaries: the CSV parser rejects control characters in `invoice_id` and `line_item_id`, and the database import RPC independently rejects the same values.
- Added parser regression tests for quoted embedded newline/tab identity values and disposable SQL regression cases for database-side rejection.
- Commits: `3df90e7`, `73b87ef`, `4d2ff46`, `513835e`, `6b0ad1a`.
- Verification: committed but not executed in this continuation. Do not treat the new regression tests as passing until run against the local/disposable environment.
- Still open: real provider-native invoice export mapping and reconciliation; runtime/browser/worker-recovery/AI-budget/monitoring acceptance evidence. No hosted Supabase, remote migration, or deployment was used.

- [x] Follow-up validation hardening: whitespace-only provider billing-dimension keys are rejected by both the CSV parser and database RPC; parser and disposable SQL regression cases added. Commits: `d02e47c`, `f36d6f2`, `035868b`, `67735fa`. Tests are authored but not executed in this continuation.

- **Invoice SQL regression fidelity (2026-11-07):** corrected database-side control-character tests to use actual newline/tab characters via PostgreSQL `chr(10)`/`chr(9)`, and added a request-ID newline case. The previous E-string fixtures used doubled backslashes and therefore tested literal backslash text rather than control characters. Commit: `51c1dd1`. SQL execution is still outstanding; no pass is claimed.

- **Invoice request-ID validation parity (2026-11-07):** added a CSV parser regression for a quoted request ID containing a newline, matching the database-side RPC regression. Commit: `95a7ddc`. Test execution remains outstanding.

- **Versioned provider pricing expansion (2026-11-07):** catalog v5 now includes official OpenAI standard rates for GPT-6 Astra, GPT-6.1 Sol, and GPT-6.1 Terra, 272K long-context bands, and separately modeled 30-minute/12-hour cache writes. Added exact arithmetic regressions for short/long context and both write lifetimes; the runtime script mirrors the coverage. Commits: `aad89f1`, `963510a`, `bba8fe9`, `48bb5e1`, `42f0ce3`. Tests have not been executed in this session. OpenAI usage extraction still does not supply cache-write lifetime token counts; no estimates are represented as actual invoice charges.

- **Pricing regression expectation correction (2026-11-07):** corrected Sol/Terra long-context expected micro-USD totals to apply the higher rate to the full 272,001-token request. Commits: `581ea73`, `f97729a`. Arithmetic checked; test execution remains outstanding.
- **Exact cache-token validation (2026-11-07):** OpenAI prompt/cache category totals are now compared using `BigInt` to prevent unsafe `Number` addition from accepting cache counts larger than reported prompt tokens. Added a max-safe-integer regression. Commits: `fda81af`, `3db1079`. Test execution remains outstanding.


## Latest implementation update — 2026-11-07

- Hardened Anthropic cache-write usage validation: lifetime token counts are now summed with exact integer arithmetic before they are compared with the provider aggregate. A mismatched or incomplete breakdown continues to mark usage as unreported so the full reservation is retained rather than undercharging.
- Added a focused regression test for exact matching and mismatching cache lifetime totals.
- Commits: `7664ce1` and `979412e`.
- Tests have been authored but not run in this continuation. No hosted Supabase, remote migration, deployment, or CI audit was performed.


## Latest implementation update — invoice reconciliation

- The invoice import endpoint now refreshes the request-level reconciliation summary after import, matching the GET endpoint and UI; it no longer reports the legacy period-only summary count.
- Added a static regression assertion for this route contract and fixed a CSV test fixture so its embedded newline is real at runtime.
- Commits: `e12f207`, `0b2733c`, `491137d`.
- Tests authored but not executed. Actual provider-export reconciliation remains unverified pending sanitized exports.


## Latest implementation update — exact usage totals

- Custom connector usage now uses exact integer addition for all reported token categories and falls back to the reserved amount when the total is unsafe or incomplete. Provider request IDs are rejected if they contain control characters.
- Shared workflow usage accounting now validates safe integer counters and uses exact addition before applying the database integer cap. Fractional or unsafe provider values retain the original reservation.
- Regression tests cover malformed counters, exact totals, embedding additions, capping and request-ID validation.
- Commits: `c95bd5d`, `574a4ca`, `51554fd`, `9156d23`, `99d05e8`, `fa8b350`.
- Tests authored but not executed. No claim of actual invoice reconciliation or production readiness.

- Follow-up test-fixture correction: the source-level request-ID regex assertion now uses the correctly escaped TypeScript string literal (`6e6cb37`).


## Latest implementation update — agent provider usage integrity

- Agent provider usage now derives OpenAI totals from validated prompt/completion counts rather than trusting a possibly missing `total_tokens` field.
- Anthropic cache lifetime and aggregate counters are validated with exact sums; malformed optional cache metadata marks usage incomplete. OpenAI cached-token metadata is also validated when supplied.
- Multi-iteration agent usage aggregation uses exact integer arithmetic. Overflow marks usage incomplete, preserving the reservation rather than settling an unsafe total.
- Regression coverage added in `src/__tests__/44-ai-usage-attribution.test.ts`. Commits: `7ff425a`, `6c0893a`, `e9f625f`, `d93455c`, `a988aca`.
- Tests authored, not executed. Provider invoice matching still needs real provider export validation.


## Latest implementation update — actual routed provider attribution

- When model routing falls back to a different provider, the completed agent audit row now stores the provider and model that actually served the run. Previously the provider column could retain the initial configured provider even though cost reservation attribution correctly reflected the fallback provider.
- Added regression coverage for the route-to-audit handoff. Commits: `109fe31`, `d4678a1`, `0dae6af`.
- Tests authored but not executed.

- Follow-up: failed routed agent runs also record the last attempted provider/model in the audit row, rather than leaving the initial provider attribution (`c4169c6`, `ed220dc`). Regression coverage added; tests not executed.


### 2026-11-07 — Extended cache-write usage persistence

- Added durable `cache_write_30m_input_tokens` and `cache_write_12h_input_tokens` fields to AI budget reservations and introduced `finalize_ai_run_cost_v3` so these dimensions are atomically persisted with the existing usage, cost estimate, and pricing version.
- The shared usage extractor accepts only explicit normalized 30-minute/12-hour counts; it does not infer missing provider usage. The pricing calculator receives the same fields and applies only catalogued rates.
- Added regression coverage for extraction, pricing arithmetic, and RPC/migration wiring.
- Changed files: `src/services/ai-budget.ts`, `supabase/migrations/0059_ai_extended_cache_write_accounting.sql`, `src/__tests__/45-ai-cost-accounting.test.ts`.
- Commits: `944dd25`, `4906756`, `359b764`.
- Tests are authored but not executed. Existing Anthropic cache-read/5m/1h usage remains supported. Provider-native export mapping and actual invoice reconciliation still require sanitized provider exports.


### 2026-11-07 — OpenAI cache usage propagation

- OpenAI-compatible provider response parsing now reads explicit `cache_write_30m_input_tokens` and `cache_write_12h_input_tokens` fields when present, validates them as safe non-negative integers, and marks malformed optional counters as untrusted usage.
- ReAct multi-iteration aggregation now sums both cache-write lifetime dimensions with exact integer arithmetic and fails closed on overflow. RAG usage type propagation includes the same dimensions.
- The shared budget finalizer persists both dimensions through migration `0059_ai_extended_cache_write_accounting.sql` and `finalize_ai_run_cost_v3`; the pricing calculator receives them for exact catalog costing.
- Regression coverage added for extraction, pricing, aggregation wiring and migration/RPC persistence. Tests authored, not executed.
- Commits: `fe7ee4b`, `9732cad`, `47afa1d`, `944dd25`, `4906756`, `359b764`, `0348910`, `1f0e2fd`, `4d6cb20`, `da15838`, `a8aa74d`.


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
- Remaining Section 1 blockers: execute migration reset and SQL/runtime tests against disposable local infrastructure; validate exact CSV/JSON response variants against sanitized real OpenAI and Anthropic exports; reconcile provider export subtotals to actual invoices including separately billed Priority Tier commitments, credits, taxes and adjustments; validate negotiated/regional profile rates against actual contracts/invoices; verify third-party native billing and signed adjustments; identify and implement any additional provider/SKU dimensions required by real invoices. Trusted scope configuration is implemented through server-managed settings and encrypted per-credential metadata, with tenant/BYOK isolation; validate its configured values against actual provider accounts and contracts.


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


### 2026-11-07 — Section 1 verification preparation

- [x] Removed duplicate Supabase migration versions by moving the three MCP migrations to 0064, 0065 and 0066, preserving their dependency order after the existing AI migrations.
- [x] Added a migration-version uniqueness guard to the local database test command.
- [ ] Run `bun run test:db` with local Supabase/Docker/Bun/PostgreSQL. Not run in this environment because Bun, Supabase CLI, Docker and psql are unavailable.
- [ ] Run runtime tests for native provider import, pricing-profile selection and budget settlement.
- [ ] Validate OpenAI CSV/Costs API JSON and both Anthropic Cost JSON shapes against sanitized real exports.
- [ ] Reconcile those exports against actual invoices, including credits, taxes, fees and separately billed Priority Tier commitments.
- [ ] Validate negotiated/regional rates against actual contracts and invoice lines.
- [ ] Validate third-party native billing and adjustment treatment using real source exports.
- [x] Supply trusted server-managed and encrypted per-credential region/tier/rate-type metadata where provider responses omit it; fail closed on missing or conflicting required scope. [ ] Validate actual configured values against provider accounts/contracts.
- No hosted Supabase project was connected and no remote migrations were applied.

### 2026-11-08 — Provider pricing scope and workflow usage propagation

- [x] Fixed workflow AI node usage propagation so OpenAI and Anthropic provider request IDs, cache dimensions and pricing scope are retained through durable budget settlement.
- [x] Anthropic workflow token totals now include separately reported cache-read and cache-write tokens, using exact integer arithmetic and failing closed on unsafe totals or incomplete cache breakdown.
- [x] Added trusted server-managed pricing scope variables and encrypted per-credential scope settings for tenant-owned OpenAI, Anthropic and Gemini API keys.
- [x] Prevented global environment pricing scope from leaking into tenant credentials and Agent Playground BYOK requests. Conflicting provider and trusted dimensions make cost incomplete instead of choosing an arbitrary rate.
- [ ] Validate trusted scope against actual provider account configuration/contracts and real invoices.
- [ ] Execute disposable SQL/runtime tests and validate native imports against sanitized real provider exports. Tests are authored but not run in this environment.
### 2026-11-08 — BYOK and custom connector settlement isolation
- [x] Agent audit settlement now carries the BYOK environment-fallback prohibition all the way to finalizeAiRunBudget.
- [x] Custom-connector AI metering uses only its own trusted credential scope and disables deployment-wide scope fallback.
- [ ] Verify the updated paths with targeted runtime tests.

### 2026-11-08 — Disposable local verification runners

- [x] Added an isolated SQL runner that starts and stops the dedicated local Supabase stack, refuses an already-running local stack before destructive reset, verifies loopback API addressing, applies migrations and runs both AI accounting SQL tests plus the existing database suites.
- [x] Added an authenticated API runtime runner that starts disposable local Supabase and Redis, builds and starts the production application and worker, uses a loopback fake AI provider, bootstraps temporary owner/member accounts, runs E2E and cleans up.
- [x] Added a browser-enabled runtime variant and a combined Phase 1 local test command.
- [x] Added docs/LOCAL_TESTING.md with local-only prerequisites and commands. No hosted Supabase project or deployment is required.
- [ ] Execute bun run test:db, bun run test:runtime:local and bun run test:runtime:browser:local in a fully provisioned local environment; no execution result is claimed yet.
- [x] Fixed replacement-worker process ownership during hard-restart E2E and made local runner log piping safe for asynchronously opened files.
- [x] Extended runtime E2E beyond token settlement: it now exercises owner pricing-profile creation, exact effective-dated RPC selection, missing-scope rejection, invoice API import with an independently supplied export total, and exact request-ID reconciliation against a synthetic local provider call.
- [x] Added runtime service-level budget settlement coverage: a reservation is finalized against the exact organization negotiated profile and persists profile version/cost; missing required scope preserves usage while refusing to invent a cost.
- [x] Added local API-level import coverage for all supported native formats (OpenAI Cost CSV/API JSON and Anthropic flattened/legacy bucketed JSON), with independent expected-total validation and checks that aggregate lines remain unallocated.
- [x] Added a single local Phase 1 SQL + runtime + browser verification command (`bun run test:phase1:browser:local`).
- [x] Added a synthetic third-party normalized billing runtime fixture covering signed usage, fee, tax, discount, credit, refund and adjustment amounts with exact net-total and unallocated-line assertions. This does not replace validation against a real third-party native export.


### 2026-11-08 — Native billing import fail-closed runtime cases
- [x] Extended the authenticated disposable-runtime E2E to submit plausible but incomplete OpenAI Costs API and Anthropic Analytics Cost reports with `has_more=true`; each must receive HTTP 400 and retain the provider pagination diagnostic.
- [x] Added Anthropic negative cases for a snapshot older than 24 hours and a service period inside the seven-day revision window; both must be rejected before invoice-line persistence.
- [x] The rejection assertion checks the complete structured response so mapper diagnostics nested in the API error details are validated, not just the top-level generic message.
- [ ] Execute these negative cases with `bun run test:runtime:local` after provisioning local Docker, Supabase CLI, Bun and dependencies. They are authored, not yet executed.
- [ ] Real provider exports, invoices, contracts and trusted account scope still need empirical validation; synthetic tests do not close those external-evidence requirements.


### 2026-11-08 — Native AWS Bedrock Cost and Usage Report support
- [x] Added AWS legacy CUR slash-delimited and CUR 2.0 snake_case CSV adapters restricted to Amazon Bedrock product rows; non-Bedrock AWS services are excluded from the AI cost ledger.
- [x] Maps AWS `lineItem/UnblendedCost` in USD to integer micro-USD with decimal precision up to 12 places and deterministic half-up rounding; preserves signed usage, fees, taxes, discounts, credits, refunds and Savings Plan negations/adjustments.
- [x] Retains AWS account, region, usage type, operation, resource, availability-zone, reservation and Savings Plan dimensions when present. No provider request IDs are fabricated; lines remain unallocated until an exact request ID exists.
- [x] Exposed `AWS Cost and Usage Report CSV (Bedrock only)` in AI Governance and added mapper plus authenticated runtime fixtures with exact signed net subtotal assertions.
- [ ] Execute the AWS CUR mapper and runtime API tests locally; authored fixtures are not a passing test result.
- [ ] Validate the adapter against a sanitized real AWS CUR export and the corresponding AWS invoice, including the correct CUR version, billing dimensions, taxes/credits and any separately billed Bedrock fees. Confirm the account's actual CUR cost basis before relying on reconciliation.

### 2026-11-08 — AWS CUR malformed-export rejection
- [x] Supplied but invalid CUR usage timestamps now fail validation; only genuinely omitted usage boundaries inherit the validated billing period.
- [x] Added mapper-level negative/positive regressions and authenticated API runtime checks asserting malformed Bedrock CUR reports create no invoice lines.
- [ ] Run the mapper tests and full disposable runtime-integration job. No execution result is claimed for this change.
- [x] Restricted AWS CUR filtering to the exact `AmazonBedrock` product code and added a regression proving unrelated product identifiers cannot enter the ledger by substring match.

- **Organization pricing period integrity (2026-11-08):** fixed the mismatch between the documented and actual registry guarantees. The database now rejects overlapping effective periods for an identical organization/provider/model/region/tier/rate-type scope while allowing adjacent half-open intervals. Historical SQL fixtures were corrected and a real insert-rejection case plus API conflict-response regression were added. Commits: `49ea112`, `91923e5`, `9f2b6fe`, `daf75a8`. Execution remains pending.
- [x] Extended the authenticated disposable-runtime pricing-profile scenario to attempt a later-starting, overlapping profile through the owner API and require an explicit overlap rejection. Commit: `e9c412a` (runtime case), `71a46cf` (assertion matches the API error contract). Runtime execution remains pending.
- [x] Closed a local verification-runner gap: added standalone `test:ai-cost-accounting` and made `test:runtime:local` execute it before the invoice reconciliation suite and disposable runtime. The Phase 1 local command now includes the dedicated pricing/cache/budget unit suite instead of relying on unrelated CI selection. Commits: `ef0ac7e`, `01eb894`, `7d48319`. Execution remains pending.
- [x] Expanded the Phase 1 local runtime preflight to execute the independent Node pricing/model-compatibility and normalized invoice CSV parser suites as well as the dedicated Bun AI accounting and invoice reconciliation tests. Commit: `eb51237`. Execution remains pending.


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

### Scheduled execution recovery correction — 2026-11-08

- A transient workflow or project ownership lookup error in `runDueSchedules` previously flowed into the “missing/inactive workflow” branch, which advanced `next_run_at` and discarded the claimed occurrence.
- The scheduler now checks both lookup error channels and throws into the existing claim-timeout retry path. Only a successful lookup proving the workflow/project is absent or inactive advances the schedule.
- Added regression contract coverage in `src/__tests__/67-schedule-lookup-recovery.test.ts`.
- Corrected the escaped-newline assertion in `src/__tests__/66-stuck-execution-cleanup.test.ts` so the abort-order regression test matches the actual update statement.
- Commits: `2315a97`, `c47463d`, `7635cc2`.
- Verification: committed source and regression files were fetched and inspected. Bun tests have not been executed in this environment; this is not a runtime pass.

### Worker startup retry correction — 2026-11-08

- `startExecutionWorker` previously retained a rejected global startup promise after Redis/queue startup failure, so subsequent startup calls immediately re-rejected instead of retrying.
- Startup now clears the cached promise only when it still owns that global slot, preserving single-flight behavior for concurrent callers while allowing a later retry after failure.
- Added regression contract coverage in `src/__tests__/68-execution-worker-startup-retry.test.ts`.
- Commits: `55df739`, `7c10f2c`.
- Source/test files were fetched and inspected; Bun tests remain unexecuted.

### Workflow credential lookup recovery correction — 2026-11-08

- `resolveNodeCredential` previously discarded the `error` returned by `safeSingle`. A transient credentials-table/PostgREST failure was therefore treated as an absent credential and surfaced as a permanent configuration failure rather than allowing retry/recovery.
- The resolver now logs the scoped lookup failure and throws a non-secret transient error. A genuinely missing credential or undecryptable credential still fails closed.
- Added regression contract coverage in `src/__tests__/69-execution-credential-recovery.test.ts`.
- Commits: `5556ce1`, `c31cd02`.
- Source and test files were fetched and inspected; Bun tests remain unexecuted.
- Follow-up: `executionCreatedBy` now also checks its database error result and refuses to silently replace an unavailable creator/ownership context with `null`, protecting nested execution attribution. Regression coverage is included in `src/__tests__/69-execution-credential-recovery.test.ts`.
- Additional commits: `db654e2`, `13410be`, `2f84b19`.

### Execution checkpoint and replay read failure correction — 2026-11-08

- Found a duplicate-side-effect recovery risk: a failed persisted execution-context read was treated as an empty context, allowing a resumed workflow to rebuild from trigger data and repeat already completed actions. The engine now fails closed on that read error.
- Replay source lookup now distinguishes a transient database error from a genuinely missing execution instead of reporting both as 404/not found.
- Added regression coverage in `src/__tests__/70-execution-checkpoint-read-fail-closed.test.ts`.
- Commits: `7aa8b68`, `b7e6dc2`.
- Source and tests were fetched and inspected; runtime tests remain unexecuted.
### 2026-11-08 — Uncertain worker lease recovery

- [x] Fixed worker error handling when heartbeat confirmation fails. The worker now aborts further node work but does not mark the execution terminally failed while lease ownership is uncertain; it releases its lease and leaves durable checkpoints for stale-running reconciliation. Ordinary execution errors still use the guarded terminal failure update.
- [x] Added `src/__tests__/71-worker-uncertain-lease-recovery.test.ts` for the uncertainty branch and ordinary failure branch.
- Commits: `5fee796`, `31125ff`. Tests remain authored but not executed; no hosted infrastructure was used.

### 2026-11-08 — Sub-workflow lookup retry safety

- [x] Distinguished transient database errors from a genuinely missing child workflow. Database errors now produce retryable `SUBWORKFLOW_LOOKUP_UNAVAILABLE`; only a successful lookup proving absence produces permanent `SUBWORKFLOW_NOT_FOUND`.
- [x] Added `src/__tests__/72-subworkflow-lookup-recovery.test.ts`.
- Commits: `ba8f514`, `29ccff5`. Runtime retry behavior remains unexecuted.

### 2026-11-08 — Execution creation lookup safety

- [x] Workflow lookup database failures now return a retryable service error rather than being misreported as a missing workflow; a successful empty lookup remains a genuine not-found result.
- [x] Concurrent replay-retry and scheduled-execution uniqueness lookups now surface database errors instead of silently falling through as though no prior execution exists.
- [x] Added `src/__tests__/73-execution-creation-lookup-recovery.test.ts`.
- Commit references: `9ac3b7f`, `d5fb3b9`. Runtime tests remain pending.

### 2026-11-08 — Scheduled occurrence commit handling

- [x] Scheduler now checks both the inactive/invalid schedule advancement and successful execution occurrence-commit updates. A failed commit remains on the existing bounded claim-timeout retry path instead of being silently reported as settled.
- [x] Added `src/__tests__/74-schedule-occurrence-commit.test.ts`.
- Commit references: `5cde34d`, `6ce0253`. Runtime tests remain pending.

### 2026-11-08 — Nested cancellation completion signaling

- [x] If a parent is durably cancelled but child enumeration fails, `cancelExecution` now surfaces a retryable partial-completion error instead of returning success. The cancellation operation remains idempotent: a caller retry can re-read the already-cancelled parent and continue cancelling descendants.
- [x] Added `src/__tests__/75-nested-cancellation-recovery.test.ts`.
- Commit references: `551251f`, `0c8a5ab`. Runtime tests remain pending.

### 2026-11-08 — Worker execution lookup error classification

- [x] Worker startup handling now distinguishes a database read failure from a genuinely absent execution. Read failures are logged and returned as temporary errors for queue retry; only a successful empty read is reported as not found.
- [x] Added `src/__tests__/76-worker-execution-read-recovery.test.ts`.
- Commit references: `12e080e`, `df604b7`. Runtime tests remain pending.

### 2026-11-09 — Workflow AI usage-ledger recovery

- [x] Fixed a duplicate-side-effect hazard in workflow AI settlement: if the provider returns but the AI usage-ledger finalization RPC fails, the engine now logs the scoped failure and preserves the returned node outcome for its durable checkpoint. The existing reservation remains available for reconciliation; the workflow no longer throws away a successful provider result before checkpointing it.
- [x] Added source regression coverage in `src/__tests__/43-ai-governance-budget.test.ts` to assert that ledger-finalization failure is caught and the node-success checkpoint remains downstream.
- Commit: `d8da781d49ff0a35f8df3c1e54d5b564caf7f3cf`; test commit: `3ede14c6f445c5ed71ad4376904a69c47bfa0f32`.
- The test is authored but has not been executed. Runtime verification and a reconciliation mechanism for reservations left pending by persistent ledger failures remain required.


### 2026-11-09 — Preserve ambiguous node state after engine interruptions

- [x] Fixed a recovery-safety defect in the worker catch path. A thrown execution-engine error no longer immediately converts a running execution into generic terminal failure. Such errors can occur after a provider side effect succeeds but before the node-success checkpoint commits; preserving the running execution allows the stale-lease reconciliation RPC to distinguish a safely resumable checkpoint from an ambiguous in-flight node and fail closed where necessary.
- [x] Deterministic node failures remain persisted by the engine's transactional `fail_node_and_execution` path. The worker still releases its lease in `finally`.
- [x] Expanded `src/__tests__/71-worker-uncertain-lease-recovery.test.ts` to assert that engine interruptions are preserved for reconciliation and are not marked failed by the worker catch block.
- Commits: `b4d47e6` implementation; `bafcc69` regression coverage. Tests authored, not executed; disposable database crash-recovery verification remains outstanding.




## Evidence-based Phase 1 completion report

See [PHASE_1_COMPLETION_REPORT.md](PHASE_1_COMPLETION_REPORT.md) for the current gate-by-gate evidence and exact exit conditions. Phase 1 remains uncertified until the disposable database/runtime/browser suites execute successfully and real sanitized provider billing exports are reconciled. The database-integration CI job explicitly includes `0063_ai_invoice_match_classification.sql` and `0064_ai_organization_pricing_profiles.sql` in addition to stale execution recovery and lease concurrency.

### 2026-11-09 — Atomic AI budget reservation attribution

- [x] Replaced the split reservation-then-attribution write with `reserve_ai_run_budget_with_attribution`. The new security-definer RPC invokes the existing organization-row-locked reservation function and records operation/provider/model metadata in the same transaction.
- [x] An attribution validation or persistence error rolls back the reservation insert. Budget-denied requests still return a denial without creating a reservation. Browser roles cannot execute the new RPC; `service_role` can.
- [x] Added `supabase/tests/0075_ai_budget_atomic_attribution.sql` for success, budget denial, rollback, and function grants. Wired it into the local disposable DB runner and CI database integration job; updated mocked AI reservation tests to use the new RPC.
- [ ] Execute the SQL and Bun regression tests against the disposable local stack. This closes the pre-provider attribution-write race; the separate recovery requirement for provider results whose finalization RPC repeatedly fails remains open.

### 2026-11-09 — Durable AI budget settlement recovery

- [x] Added sanitized pending-settlement evidence to the shared AI finalizer before pricing-profile lookup and final usage/cost settlement. The snapshot contains bounded token/cache counters, model, pricing scope, usage completeness and provider request IDs only; it never stores prompts, outputs, credentials or provider response bodies.
- [x] Added service-role-only database RPC `record_ai_run_pending_settlement` and migration `0076_ai_budget_pending_settlement.sql`. Identical snapshots are idempotent; conflicting evidence cannot overwrite a pending snapshot.
- [x] Expanded the worker reconciliation sweep to all governed AI operations using durable pending snapshots, plus legacy workflow AI reservations recovered only from a durable successful node checkpoint. Missing/running/error/unknown checkpoints remain reserved and counted against the budget.
- [x] Made final settlement tolerate a concurrent worker that already committed the exact same result. A conflicting status or token count remains an error.
- [x] Added `src/__tests__/98-workflow-ai-budget-reconciliation.test.ts` cases for pricing lookup failure after snapshot persistence, direct AI settlement without a workflow checkpoint, failed/unknown provider outcome, legacy workflow success/error/missing checkpoints, incomplete usage and repeated ledger outage.
- [x] Added `scripts/test-ai-budget-reconciliation-runtime.ts` and wired it into the disposable authenticated runtime E2E; it covers both direct AI usage snapshots and legacy workflow checkpoint recovery on local Supabase.
- [ ] Run migration `0076`, its SQL regression, the Bun failure-injection tests and the local runtime reconciliation suite on disposable PostgreSQL/Supabase. They are committed and wired, not executed in this environment.

### 2026-11-09 — Timeout persistence and recovery semantics

- [x] Added a bounded execution timeout input (1,000–300,000 ms) and persisted it on the execution record with migration `0077_execution_timeout_snapshot.sql`.
- [x] Queue-publication recovery, stale-worker re-enqueue, explicit retry and confirmed replay now restore the same persisted timeout. The execution-detail API returns the safe timeout field needed by retry clients.
- [x] Added SQL and Bun regressions for the timeout bounds, persistence through worker status changes and API/worker/replay/retry wiring. Migration `0077` is in the disposable DB runner and CI database job.
- [x] Extended runtime E2E with accepted-but-delayed fake AI provider requests. It asserts that a node timeout and in-flight cancellation retain a failed reservation with null actual usage and the full reserved amount.
- **Limit:** the configured timeout is the node-runner timeout passed through the execution; it is not a total wall-clock deadline for an arbitrarily long multi-node workflow.
- [ ] Execute these tests against the disposable local runtime and database.

### 2026-11-09 — Replay, retry and side-effect safety verification

- [x] Added a runtime case that retries a deterministic pure-node failure from a new execution and verifies the original execution lineage and timeout.
- [x] Added a runtime case where an AI provider call succeeds and a later formula node fails. The full-workflow retry endpoint must return `RETRY_MAY_DUPLICATE_SIDE_EFFECT` (409), and the instrumented provider call count must remain unchanged.
- [x] Added an assertion that reading execution details and recorded step logs does not invoke an AI provider. Existing branch tests verify selected-node output and persisted skipped-node reasons, and confirmed replay creates a distinct execution.
- [x] Expanded the retry-policy unit tests for completed AI/MCP/connector operations, HTTP mutations and unknown worker/provider outcomes.
- [ ] Run the branch/replay/retry/side-effect E2E scenarios and the complete Bun suite against the disposable runtime.

### Additional Phase 1 hardening — 2026-11-09

- Pending usage evidence is now persisted before the reservation attribution read. A transient attribution-read failure can no longer prevent the provider usage snapshot from being saved.
- The database RPC now rejects any non-allowlisted field, payloads above 32 KiB, malformed/non-integer token counters, malformed pricing dimensions, and provider request IDs outside 1–200 characters / 100 entries. Prompts, outputs, arguments and credentials are not accepted by the pending snapshot RPC.
- For failed calls or any completed call whose provider usage was not explicitly reported, the database derives the pending token amount from the reservation row itself. A smaller caller-supplied number cannot release budget.
- Added failure-injection coverage for attribution-read failure after snapshot persistence, and SQL cases for prompt-field rejection, overlong request-ID rejection and full-reservation retention when usage is unreported.
- Verification status is unchanged: tests are authored and wired but have not been executed in this environment.

### 2026-11-09 — Incomplete usage cannot generate partial cost estimates

- [x] The shared AI finalizer now requires `usageReported === true` before persisting input, output, embedding or cache token dimensions for cost estimation. A missing completeness flag is normalized to unavailable in the durable usage snapshot.
- [x] The full budget reservation remains charged when usage is false, missing or ambiguous; partial counters are not converted into a fabricated billable estimate.
- [x] Added unit failure/reconciliation coverage and extended the local database runtime fixture to supply partial counters with `usageReported: false`, then assert the entire reservation is retained and all billable token dimensions and estimated cost remain NULL.
- [x] The pending-settlement database RPC now rejects a NULL status, with a SQL regression case.
- [ ] Execute affected Bun, SQL and local runtime suites; these source and fixture changes remain unexecuted in this environment.

### 2026-11-09 — Fair scheduling for pending AI budget recovery

- [x] Added `reconciliation_checked_at` with an epoch default and indexed pending/legacy reservation scan paths.
- [x] The worker stamps each attempted row before processing and orders by oldest attempt. Failed settlements, invalid snapshots and ambiguous legacy checkpoints are revisited after the grace interval, while unattempted later rows advance through the batch instead of being starved by the first failing page.
- [x] Added a 101-row unit regression proving that the first 100 rows are attempted once and the next sweep reaches the remaining row, plus a SQL regression for the default/attempt timestamp lifecycle.
- [ ] Run the Bun fairness regression and migration 0076 SQL test on disposable local PostgreSQL/Supabase.

### 2026-11-09 — Stable native invoice import identities

- **Implemented:** OpenAI Cost CSV, OpenAI Costs API JSON, Anthropic Cost API JSON, and AWS Bedrock CUR rows without provider-supplied line IDs now receive deterministic SHA-256 identities derived from canonical normalized billing dimensions. Rows sharing dimensions receive deterministic occurrence suffixes ordered by signed micro-USD amount. Amount is deliberately excluded from the identity so a revised charge collides with the prior immutable line and is rejected by the import RPC rather than being counted as a second charge. The identity no longer depends on export row position; identical repeated rows receive deterministic occurrence suffixes.
- **Why:** provider exports may reorder rows between downloads or after a report refresh. Row-index-based IDs caused the same invoice facts to be imported under new identities, bypassing the database's `(org, provider, invoice_id, line_item_id)` duplicate guard and potentially double-counting actual spend.
- **Changed files:** `src/lib/ai-provider-export-mappers.ts`, `src/__tests__/46-ai-invoice-reconciliation.test.ts`.
- **Regression coverage:** reordering OpenAI CSV rows, OpenAI Costs API result rows, Anthropic rows, and AWS CUR rows without a source line ID must preserve the exact set of import identities; duplicate identical OpenAI rows remain distinct but stable; changing an amount while retaining the same billing dimensions retains the identity so the database rejects the immutable-fact change.
- **Verification:** tests are authored; no Bun or database test was executed in this environment. No CI was run and no hosted Supabase was used.

### 2026-11-09 — Exclude volatile Anthropic report metadata from invoice identity

- **Implemented:** Anthropic `data_refreshed_at` remains a freshness-validation input but is no longer stored as an immutable invoice billing dimension. Re-fetching an unchanged report at a later refresh timestamp therefore does not change the normalized billing facts or create an invoice identity conflict.
- **Regression coverage:** the native mapper identity test imports the same Anthropic facts with different refresh timestamps and reordered rows; line IDs remain stable and refresh metadata is absent from persisted dimensions.
- **Changed files:** `src/lib/ai-provider-export-mappers.ts`, `src/__tests__/46-ai-invoice-reconciliation.test.ts`.
- **Verification:** authored, not executed. No CI or hosted database was used.

### 2026-11-09 — Native invoice time-bucket validation

- **Implemented:** OpenAI Cost CSV and Anthropic Cost API adapters now distinguish omitted bucket timestamps from malformed supplied timestamps. Omitted optional boundaries may use the explicitly supplied service period; malformed, whitespace, impossible-date, or out-of-period supplied values reject the entire import instead of silently falling back to a broader period.
- **Regression coverage:** malformed OpenAI start/end and Anthropic start/end timestamps reject; omitted boundaries retain the documented service-period fallback.
- **Changed files:** `src/lib/ai-provider-export-mappers.ts`, `src/__tests__/46-ai-invoice-reconciliation.test.ts`.
- **Verification:** tests are authored, not executed. No CI or hosted Supabase was used.


### 2026-11-09 — Atomic AI budget reconciliation claims

- **Defect fixed:** concurrent execution-worker processes could select the same overdue AI reservation and both update its reconciliation-attempt timestamp, causing duplicate reconciliation work during the same retry window.
- **Implementation:** pending-snapshot and legacy-workflow scans now fetch the previous `reconciliation_checked_at` value. The claim update compares that exact value and rechecks the grace cutoff while changing the timestamp. Only the first worker can update the row; competing workers receive no row and skip it. This is a database compare-and-set claim, not a process-local mutex.
- **Regression coverage:** the budget recovery wiring test asserts both candidate queries include the prior timestamp and the claim update uses the compare-and-set predicate.
- **Changed files:** `src/services/ai-budget.ts`, `src/__tests__/43-ai-governance-budget.test.ts`.
- **Verification:** tests authored, not executed. No CI, hosted Supabase, remote migration, or deployment was used.


### 2026-11-09 — Monitoring diagnostic credential redaction

- **Defect fixed:** health-check diagnostics could include credentials embedded in database/API URLs, signed query parameters, JWT-shaped tokens, or AWS access-key identifiers. The monitor forwards bounded diagnostic strings to an external alert webhook, so those values could otherwise escape the health endpoint.
- **Implementation:** diagnostic sanitization now redacts URL user-info across URL schemes, common secret query parameters, JWT-shaped values, OpenAI/Anthropic API-key prefixes, and AWS access-key identifiers before alert payload construction and local logging.
- **Regression coverage:** added a webhook-payload test containing a PostgreSQL URL with credentials, signed URL query secrets, a JWT-shaped value, and an AWS access-key identifier; none may appear in the delivered alert.
- **Changed files:** `scripts/lib/health-monitor.mjs`, `scripts/monitor-health.test.mjs`.
- **Verification:** test authored, not executed. No CI or hosted monitoring endpoint was used.


### 2026-11-09 — Gemini custom-connector AI budget enforcement

- **Defect fixed:** custom REST connector metering recognized OpenAI chat/embedding and Anthropic Messages requests, but a Gemini REST `generateContent` request to Google's Generative Language API was treated as an ordinary HTTP call and bypassed the shared AI token reservation/finalization ledger.
- **Implementation:** recognize the Gemini `/models/{model}:generateContent` endpoint and request shape; extract the model from the path; validate and bound `generationConfig.maxOutputTokens` (inserting a conservative default when absent); reserve organization tokens before outbound execution; and settle reported prompt/candidate token counts from `usageMetadata`. Missing or incomplete usage continues to retain the conservative reservation.
- **Regression coverage:** added a source contract asserting Gemini request recognition, token-limit enforcement, usage extraction, and reservation-before-fetch ordering.
- **Changed files:** `src/services/node-executor-registry.ts`, `src/__tests__/45-ai-cost-accounting.test.ts`.
- **Verification:** test authored, not executed. No CI, hosted Supabase, or real Gemini provider request was used.


### 2026-11-09 — Gemini usage-dimension reconciliation hardening

- Extended Gemini custom-connector settlement beyond prompt/candidate counts: thinking tokens are included in output usage, cached-content tokens are persisted as cache-read usage, and a supplied total-token count is checked against prompt + candidate + thinking counts.
- Malformed, incomplete, inconsistent, or impossible cache counters mark usage incomplete so the budget finalizer retains the conservative reservation rather than recording understated usage.
- Added regression source-contract assertions for these usage dimensions and validation.
- **Changed files:** `src/services/node-executor-registry.ts`, `src/__tests__/45-ai-cost-accounting.test.ts`.
- **Verification:** authored, not executed. No CI, hosted Supabase, or real Gemini request used.


### 2026-11-09 — Preserve successful metered integration results during ledger outages

- **Defect fixed:** a metered OpenAI/Anthropic integration could successfully receive a provider response, then lose the returned output if usage settlement failed. The catch path also attempted to finalize that successful request as failed, risking budget release and encouraging a duplicate provider request.
- **Implementation:** distinguish a completed provider response from a provider-operation failure. If settlement fails after a successful response, preserve the provider data in the returned result, mark the result non-retryable with `AI_USAGE_FINALIZATION_FAILED`, and leave the reservation pending for the durable AI budget reconciliation worker. Only provider-operation failures are finalized as failed.
- **Regression coverage:** `src/__tests__/97-ai-model-gate-integrations.test.ts` injects a usage-ledger failure after a successful provider response and asserts output preservation, one provider call, non-retryable status and a still-reserved budget row.
- **Changed files:** `src/services/integration-manager.ts`, `src/__tests__/97-ai-model-gate-integrations.test.ts`.
- **Verification:** tests authored, not executed. No CI, hosted Supabase, live provider or remote migration was used.
