# LaylaFlow AI — Audit Implementation Report

## Implemented

### Release and build hygiene
- Restored the missing tracked CI and production startup files from the repository's Git history rather than creating placeholder replacements.
- Corrected the custom-connector URL-safety import path and updated the production migration documentation through migration `0032`.
- Extended `scripts/verify-production.mjs` with regression checks for AI drafts, request limits, connector CRUD, redirect safety, workflow templates, and credential isolation.

### AI workflow drafting
- Added `POST /api/v1/ai/workflows/generate`, scoped to an authenticated organization member and a project belonging to that organization.
- Added rate limiting, streaming request-size limits, structured output parsing, workflow schema/DAG validation, a maximum generated graph size, and rejection of unsupported node types.
- Added sanitization of generated credential references, secret-like fields, and sensitive HTTP headers.
- Added a canvas **AI Draft** action. Generated definitions are applied only to the editor; the endpoint does not save or execute them.
- Automatically adds a real manual-start node when needed and inserts human-approval gates before generated email, Slack, custom-connector, and HTTP actions.
- Validates custom-connector and sub-workflow references against the current organization/project and surfaces configuration warnings in the UI.

### Workflow execution and editor correctness
- Added a safe `{{path.to.value}}` resolver with nested object support, typed exact-value interpolation, bounded recursion/string size, and blocked access to secret-like paths and prototype properties.
- Preserved object/number/boolean values for Set Variable instead of coercing them to JSON strings.
- Added an actual manual-trigger executor and backward-compatibility mappings for supported legacy trigger/action/transform/wait nodes.
- Added real router output handles and validation for configured router routes.
- Implemented merge behavior using direct upstream outputs instead of flattening unrelated global context.
- Added a real RAG query node connected to the existing retrieval pipeline.
- Hid generic/unsupported palette entries instead of advertising them as working features. Legacy Loop nodes now fail validation with a migration message rather than running as if iteration were supported.
- Added credential selectors for supported AI, Gmail, Slack, custom-connector, and sub-workflow configuration.

### Security and reliability
- Added streaming request and response size limits, including support for empty and plain-text REST responses.
- Blocked authenticated redirects in provider connectors and server-side AI/integration calls.
- Hardened custom-connector CRUD, explicitly mapping API fields to database columns, validating operations, bounding request bodies, constraining operation URLs to the configured origin, encoding path parameters, checking credential auth types, and failing closed on missing credentials.
- Prevented generic HTTP nodes from storing/sending plaintext authentication headers; authenticated arbitrary APIs should use a published custom connector and project credential.
- Added provider-specific credential checks so Slack, Gmail, OpenAI, Anthropic, and RAG paths cannot silently use a credential from another provider.
- Routed the Slack workflow send action through the shared redirect-blocking, timeout-bounded HTTP client; added a static release invariant to prevent regression.
- Expanded URL checks for embedded credentials, trailing-dot localhost, IPv4 reserved ranges, IPv6 mapped IPv4, and IPv6 special ranges.
- Treats retrieved RAG content as untrusted evidence and bounds the context sent to the model. RAG no longer accepts arbitrary caller-supplied API keys or provider URLs.

### Regression coverage
Added Bun tests for:
- Bounded request/response handling.
- Custom connector origin and path-parameter safety.
- Manual triggers, condition/router handles, incomplete draft configuration, plaintext secret headers, and unsupported loop nodes.
- Workflow template resolution and secret-path protection.
- Provider redirect blocking.
- URL safety edge cases.

## Verification performed in this environment

- `node scripts/verify-production.mjs` — **passed** all static production invariants.
- TypeScript `transpileModule` syntax check — **passed** for all 223 TypeScript/TSX source files (zero syntax diagnostics).
- Targeted runtime smoke checks — **passed** for URL safety, connector origin/path parameters, template resolution, request/response bounds, redirect blocking, DAG configuration rules, and palette contracts.
- `git diff --check` — **passed** on the implementation working tree before packaging; this extracted release archive has no Git metadata.

## Not certified yet

This environment does not have Bun or the project's installed dependencies, and no live Supabase/Redis/provider credentials were available. Therefore the complete Bun test suite, full dependency-aware TypeScript check, production build, live RLS tests, worker crash/recovery tests, OAuth provider tests, and end-to-end browser tests have **not** been run. The attempted global `tsc` run is blocked by missing project dependencies/types; it also reports a pre-existing `ImportMeta.dir` typing error in `src/__tests__/16-rls-lockdown.test.ts`.

The URL-safety module still documents the DNS-rebinding limitation: application-level hostname checks are not a substitute for pinned egress or network/firewall controls. Legacy Loop workflows also require migration because the current engine does not implement per-item subgraph execution; validation now blocks them rather than silently pretending they work.

## Release gate

Before production deployment, run the restored CI pipeline in an environment with the locked Bun version and dependencies, then run staging integration tests against real Supabase/Postgres and Redis/BullMQ, verify OAuth/API credentials with live provider accounts, and confirm network egress rules block private and metadata destinations.

## Additional roadmap implementation pass

### AI workflow explanation
- Added `POST /api/v1/ai/workflows/explain` with organization/project-scoped workflow lookup, workflow-schema validation, structural validation warnings, redacted context, request bounds, and per-user rate limiting.
- Added an **Explain** action to the canvas. It only explains the saved workflow and reports validation warnings; it does not edit or save the definition.

### AI execution diagnosis
- Added `POST /api/v1/ai/executions/debug` with organization-scoped execution access checks, bounded node-log retrieval, sensitive-value redaction, sanitized error messages, bounded context, and per-user rate limiting.
- Added **AI Diagnose** to execution details. It shows likely causes and reviewable recommendations; the route explicitly reports `applied: false` and never retries or mutates the workflow/execution.

### Guided onboarding
- Added a dashboard checklist for project creation, valid integration credentials, workflow creation, and first successful execution. Progress is derived from existing application data; no new personal event-tracking table or third-party analytics service was introduced.

### Additional verification
- Extended `scripts/verify-production.mjs` to guard the advisory-only behavior and tenant scoping of the new AI endpoints and their UI entry points.
- Static production verification passed after these additions.
- TypeScript/TSX transpilation syntax check passed for all 219 source files with zero syntax diagnostics.

### Still outstanding from the roadmap
- Full dependency-aware lint/typecheck/test/build CI remains unverified because the project dependencies and locked Bun runtime are not installed in this environment.
- Durable product-funnel analytics, customer-specific billing/subscription enforcement, and cost/usage quotas need product-plan decisions and a live billing/provider setup before they can be safely claimed as implemented.
- Worker crash/recovery and idempotency behavior still require real Redis/BullMQ and database integration tests; static source checks cannot prove behavior under concurrency.
- Staging deployment, rollback drills, live OAuth/provider checks, accessibility/browser E2E, and customer validation have not been performed.

### Execution retry correctness and idempotency (additional pass)
- Fixed the organization-scoped execution projection so retry routes can read the immutable `workflow_definition` and `workflow_version` snapshot stored with the failed execution.
- Retry now fails closed if that snapshot is missing or malformed instead of silently running the workflow's current, potentially changed definition.
- Added `replay_of` lineage for retries and explicit `Idempotency-Key` support, with a stable per-failed-execution default to make repeated clicks converge on one retry by default. Callers can deliberately request another retry with a new key.
- Added migration `0030_idempotent_execution_retries.sql` with a partial unique index for `(replay_of, retry_request_key)` and documented it in `PRODUCTION.md`.
- Concurrent duplicate retry inserts resolve to the already-created retry execution instead of enqueueing a second job.
- Added production static invariants for snapshot-preserving retries and idempotency enforcement.

Verification for this pass:
- `node scripts/verify-production.mjs` — passed.
- TypeScript syntax transpilation for the three modified TypeScript files — passed with zero syntax diagnostics.
- Full typecheck, test suite, migration execution against Supabase, and queue-concurrency tests remain unverified because locked Bun dependencies and live infrastructure are not available in this environment.


## Scheduled execution crash safety (additional pass)

- Fixed the scheduler's enqueue/advance crash window: schedule claims now have a lease, stable occurrence timestamp, and fencing token. A stale worker cannot clear or advance a claim owned by a newer worker.
- Added `schedule_run_key` uniqueness to executions. Reprocessing the same cron occurrence resolves to the original durable execution rather than creating a second run; pending-execution recovery can publish its queue job if the original process died after inserting the execution.
- Added migration `0031_idempotent_schedule_claims.sql` and production rollout documentation.
- Verification remains static/syntax-level only in this environment; SQL migration execution and Redis/Supabase concurrency tests still require the configured integration environment.

### Worker authorization and queue-recovery hardening (additional pass)

- Fixed the active-workflow guard: `startExecution` now selects `is_active` before enforcing `requireActive`, avoiding an undefined field being treated as an inactive workflow.
- Scheduled executions remain durably `pending` when Redis enqueue fails after the execution insert. The schedule occurrence can advance because the pending-execution recovery loop can retry publication with the same execution/job ID; a transient queue failure no longer permanently consumes that occurrence as a failed run.
- Worker queue payload `workflowId` and `projectId` are checked against the persisted execution row before processing, and execution credential scope is taken from the database record rather than trusting queue payload data.
- Transient `claim_execution` RPC errors no longer mark executions failed. Pre-claim failures can only update a still-pending execution, while running-execution failures require the current worker lease.
- Scheduled workflow lookup additionally confirms that the workflow's project belongs to the organization recorded on the schedule before execution.
- Extended `scripts/verify-production.mjs` with regression guards for the active flag projection, scheduled queue recovery, queued-scope verification, pending-only pre-claim failure updates, transient claim errors, and schedule organization scope.

Verification for this pass:
- `node scripts/verify-production.mjs` — passed all production invariants.
- TypeScript/TSX syntax transpilation — passed for all 219 source files with zero syntax diagnostics.
- Full Bun tests, dependency-aware typecheck/build, live Supabase migration execution, and Redis/BullMQ failure-injection tests remain unverified in this environment.


### Worker lease heartbeat fail-closed handling (additional pass)

- Fixed the heartbeat monitor so it checks the resolved Supabase RPC `{ error }` result and the boolean result, not only promise rejection. A `false` result means the worker no longer owns the lease.
- If the heartbeat errors or returns false, the worker aborts execution-scoped node work, stops scheduling later workflow nodes, and marks the execution failed only through the guarded update that still requires its worker lease. If an in-flight operation returns after abort, its node is marked `EXECUTION_OUTCOME_UNKNOWN` for explicit review rather than checkpointed as success or silently skipped.
- Added a regression contract and production static verifier checks for this lease-loss path.

Verification for this pass:
- `node scripts/verify-production.mjs` — passed after the change.
- Bun tests, dependency-aware typecheck/build, and real worker lease fault-injection remain unverified in this environment.


### AI agent endpoint configuration validation (additional pass)

- Auditing `src/app/api/v1/ai/agent/run/route.ts` found that a caller supplying a remote provider but no API key could reach the provider with an empty auth header and receive a confusing upstream 500.
- The route now validates non-empty keys for OpenAI/Anthropic before invoking the provider; the explicitly configured local provider remains able to operate without a remote provider key.
- Added a regression contract and static release guard. The broader agent product is still incomplete because this route passes an empty tool list and is not connected to a first-class agent UI; this patch fixes input validation only, not tool-enabled agent functionality.

## Final CTO audit pass (27 October 2026)

- Added `CTO_AUDIT.md`, a source-backed product and engineering audit covering architecture, security, reliability, integrations, AI/agent capability, enterprise governance, developer platform, observability, monetization, roadmap, and competitor positioning.
- Corrected the worker lease-heartbeat path to inspect both Supabase's resolved RPC error and the boolean ownership result. On lease loss, execution is aborted cooperatively; an in-flight node that returns after abort is recorded as `EXECUTION_OUTCOME_UNKNOWN` for human review.
- Added bounded input validation for remote-provider credentials on `POST /api/v1/ai/agent/run`; local-provider calls require explicit server-side configuration.
- Added regression-contract tests and production static invariants for these fixes.

Repository inventory before the transactional approval slice:
- 221 TypeScript/TSX source files; 57 API route files; 31 SQL migrations; 28 Bun test files.
- `node scripts/verify-production.mjs` — passed all available static production invariants.
- TypeScript `transpileModule` syntax check — passed across all 221 source files, with zero syntax diagnostics.
- Updated ZIP integrity check — passed.

Important limitations: source transpilation checks syntax, not full semantic type correctness. The complete Bun suite, dependency-aware typecheck, lint, production build, migrations against PostgreSQL/Supabase, Redis/BullMQ concurrency/fault-injection, browser E2E, provider contract tests, load tests, and independent penetration testing are still unverified because dependencies and live services are unavailable in this checkout. The CTO audit distinguishes repository-confirmed gaps from recommended future work and competitor claims are based on cited official vendor documentation.


## Transactional human approval inbox (additional implementation pass)

- Added migration `0032_transactional_human_approvals.sql` with service-role-only RPCs to atomically pause an execution for approval, resolve a decision, and expire overdue approvals.
- Replaced sequential approval creation writes with one transactional RPC so a crash cannot leave only an approval row or only a waiting node checkpoint.
- Rejection now marks the execution cancelled in the same transaction as the decision, preventing downstream side-effecting nodes from running after a rejection. Approval expiry also cancels the waiting execution.
- Added the owner/admin Approval Inbox workspace page, pending and decision-history views, action preview metadata, reviewer notes, and explicit approve/reject confirmation. API routes enforce the same role boundary.
- Fixed queue recovery to re-publish a durable pending execution when its previous BullMQ job is completed; worker duplicate jobs no longer reclaim an execution that is already waiting for approval.
- Verification in this environment: production static verifier, source syntax transpilation, package/archive integrity. Full Bun suite, Next.js build, migration application, and live database/Redis concurrency tests remain release gates.


Latest repository inventory after the provider-webhook implementation: 226 TypeScript/TSX source files, 57 API route files, 33 SQL migrations, and 30 Bun test files. The latest full-source syntax pass covered all 227 TypeScript/TSX files with zero syntax diagnostics.

## Provider webhook triggers and management UI (additional implementation pass)

- Added migration `0033_provider_webhook_triggers.sql` for an explicit signature protocol and optional provider event allowlist.
- Added Stripe-compatible timestamped HMAC signature verification with a five-minute replay window, support for multiple `v1` signatures during secret rotation, strict constant-time comparisons, and raw-body signing. Generic LaylaFlow HMAC endpoints remain supported.
- Stripe event IDs are used as delivery idempotency keys when standard idempotency headers are absent; optional event filters are evaluated only after signature verification.
- The webhook management API accepts a Stripe signing secret and optional event type allowlist, encrypts the secret, never echoes provider-supplied secrets, and avoids offering an incompatible secret-regeneration flow for Stripe.
- Fixed ingress path normalization so the public `/api/webhooks/{path}` URL matches the stored path segment, and added the required Next.js dynamic route (the previous root-only route could not receive path-specific endpoints).
- Added a first-class Webhook Triggers page to create and inspect generic/Stripe endpoints, copy endpoint URLs and one-time generic secrets, rotate generic secrets, and delete endpoints. Management mutations are owner/admin-only on both the server and UI.
- Added regression tests for valid/invalid HMAC, Stripe timestamp/replay rejection, route normalization, and secret boundaries.

Verification performed for this pass:
- `node scripts/verify-production.mjs` — passed after updating migration and provider-signature invariants.
- TypeScript `transpileModule` syntax check — passed across all 226 TypeScript/TSX files, with zero syntax diagnostics.
- Runtime smoke checks for the standalone signature-verification module — passed 7 assertions.
- Inventory: 227 TypeScript/TSX files, 58 API route files, 33 SQL migrations, and 30 Bun test files.

Not verified: Bun test execution, semantic typecheck, Next.js build, migration application to a live Supabase/Postgres database, and delivery against a real Stripe account. Provider webhooks must be configured in Stripe Dashboard; this implementation does not automatically create or renew Stripe-side destinations and does not add polling triggers for other providers.

## AI agent tool broker and playground (additional implementation pass)

- Replaced the agent endpoint's empty tool list with server-created tools bound to an explicitly selected project and 1–10 valid credentials.
- Added a first-class AI Agent Playground UI with provider/model configuration, BYOK API-key input, project and credential selection, run output, bounded tool activity, and token usage. Provider API keys are not persisted as credentials.
- Added an explicit allowlist of read-only operations for Airtable record listing, Stripe customer listing, Google Sheets row reading, Gmail message reading, Notion database queries, and GitHub pull-request listing. Write/send/update/delete/charge operations are not exposed to autonomous agents.
- The broker verifies that the project belongs to the active organization, credentials belong to that project and are valid, and the credential project/provider/validity still match immediately before execution. The integration manager also accepts an expected-scope assertion so the final credential lookup enforces the same project/provider boundary.
- Tool schemas are generated server-side from connector manifests. Client-supplied tool definitions are rejected; unknown arguments are rejected; tool arguments and results are capped at 32 KiB; agent runs are capped at 8 tool calls per step and 20 per run.
- Tool results are redacted for secret-like fields. Structured logs record run ID, user/project, provider, operation, duration, success, and token usage without logging tool arguments or result payloads. API responses expose final answer and tool-action summaries rather than the model's intermediate thought field.
- Added regression tests and release invariants for allowlists, credential scoping, output/call limits, endpoint wiring, and playground reachability.

Verification: production static invariants and syntax transpilation are run for this pass. The full Bun suite, semantic typecheck, Next.js build, and real provider/connector calls remain unverified because Bun and project dependencies are unavailable. Agent write operations remain intentionally disabled until they can be routed through human approval and a durable action audit trail.

Latest repository inventory after the agent-tool implementation: 230 TypeScript/TSX files, 58 API route files, 33 SQL migrations, and 31 Bun test files.

## Execution observability and live timeline refresh (additional implementation pass)

- Fixed the execution detail view so entering a run actually fetches its execution record and node-execution rows from the API; previously the detail page relied on client-store data without invoking the existing fetch actions.
- Added an execution-by-ID refresh action that refreshes the selected record without replacing the entire execution history list, including records that are older than the history page's current window.
- Normalized node-execution database rows from snake_case into the frontend's typed camelCase model instead of unsafe-casting raw API rows. This restores correct node IDs, timestamps, durations, retries, inputs, outputs, and error presentation in the timeline.
- Active pending/running/waiting executions now refresh their execution state and node timeline every three seconds, with timer cleanup on unmount/status change and a manual accessible Refresh control.
- Bounded the node-log API to 1–200 rows per request, supports validated offset pagination and status filtering, returns total/hasMore metadata, explicitly scopes reads to the already-authorized execution, and redacts sensitive input/output/error fields.
- Updated the node status type and timeline styling to represent the `waiting` state used by human-approval checkpoints.
- Added static regression tests and production release invariants for bounded pagination, status validation, mapping, initial loading, and polling cleanup.

Verification for this pass:
- `node scripts/verify-production.mjs` — passed, including new execution observability invariants.
- TypeScript `transpileModule` syntax check — passed across all 231 TypeScript/TSX source files with zero syntax diagnostics.
- Full Bun tests, dependency-aware typecheck, Next.js build, and live database/worker/browser tests remain unverified because dependencies and live services are not available in this environment.

Latest repository inventory after execution observability work: 231 TypeScript/TSX source files, 58 API route files, 33 SQL migrations, and 32 Bun test files.


## Durable AI agent run history and tool-action audit (additional implementation pass)

- Added migration `0034_durable_agent_run_audit.sql` with tenant-bound `agent_runs` and `agent_tool_actions` tables, status constraints, foreign keys, and history indexes. Direct `anon`/`authenticated` Data API access is revoked; server routes use the service-role client after live membership checks.
- Agent run lifecycle records persist provider/model, project/user/organization, running/completed/failed status, token counts, bounded tool counts, timestamps, and a coarse error code. Prompts, API keys, model reasoning, tool arguments, and tool outputs are not persisted.
- Each tool attempt now creates a durable audit record before invoking the integration provider, then records success/failure and duration. If a start audit record cannot be created, that tool call is blocked. Tool errors in the audit store use coarse codes rather than raw exception strings.
- Added `GET /api/v1/ai/agent/runs` with a 25-run history window and a 500-action cap. Members see their own runs; owners/admins can see organization runs. The endpoint uses explicit projections and does not return tool payloads.
- Added a Recent Agent Runs UI with run status, model/provider, project, token counts, tool-call lifecycle, timing, and safe error codes.
- Added regression contracts for migration privilege boundaries, metadata-only persistence, write-before-provider ordering, tenant-scoped history, and UI wiring.

Verification for this pass: static production invariants, syntax transpilation, and archive integrity are being checked. Bun execution, semantic TypeScript checking, Next.js build, and live PostgreSQL/RLS/provider tests remain unverified without the dependencies and services.

Inventory at the durable agent audit/history checkpoint (before migration 0035): 234 TypeScript/TSX source files, 59 API route files, 34 SQL migrations, and 33 Bun test files. The production invariant verifier passes and the global TypeScript transpile-only syntax pass reports zero syntax diagnostics across all 234 source files. The full Bun suite, semantic typecheck, production build, migration application, and live database/connector integration tests have not been run in this environment.


## Continued implementation — immutable agent action proposals (migration 0035)

- Added `agent_action_proposals` with tenant/project/run/credential scope, private action arguments, a PostgreSQL-computed SHA-256 digest, expiration, and owner/admin decision metadata. RLS is enabled and direct browser-role access is revoked.
- Added a database trigger that prevents mutation of the payload, digest, scope, operation, title, and summary after proposal creation. Decision RPC locks the row, checks pending/expiry/hash, and records approval or rejection atomically.
- Added proposal-only agent tools for Google Sheets `append_row`, Notion `create_page`, and GitHub `create_issue`. These validate against server-side connector manifests and recheck the credential. They only write proposal records; they never invoke the provider operation.
- Added owner/admin-scoped proposal listing and decision APIs. The list response returns only a secret-redacted action preview to owner/admin reviewers; decisions require the database-computed digest and explicitly return `executionStarted: false`. Proposal creation is deduplicated per run/credential/operation/payload hash.
- Added a proposal review card in the AI Agent Playground. UI states that approval records authorization only and does not execute the action.
- Verification caveat: this code path has not been exercised against a live Supabase project or provider. The migration is not applied in this environment. The Bun suite, semantic typecheck, production build, and live DB/RLS/provider tests remain unverified. Do not enable provider writes until an idempotent executor and crash-recovery lifecycle are implemented and tested.

Latest repository inventory after proposal lifecycle work: 237 TypeScript/TSX source files, 61 API route files, 35 SQL migrations, and 34 Bun test files.

## Continued implementation — one-time approved agent action execution (migration 0036)

- Added `0036_agent_action_execution_once.sql` with execution state (`not_started`, `running`, `succeeded`, `failed`, `unknown`), attempt/finish timestamps, coarse result codes, duration, and executor identity.
- Added an atomic claim RPC that accepts only approved, unexpired proposals, verifies the supplied SHA-256 against both the immutable digest and the stored JSONB payload, rechecks project organization and credential/project/provider validity, and transitions `not_started` to `running` under a row lock. A proposal cannot be claimed twice.
- Added an owner/admin-only explicit execute endpoint for the allowlisted Google Sheets append-row, Notion create-page, and GitHub create-issue operations. It revalidates the current connector manifest and argument schema, then invokes the integration manager with the stored immutable payload and current project/provider scope.
- Added conservative ambiguity handling: connector errors and thrown transport errors become `unknown`, not retryable failures; provider response bodies are not returned to the browser. A success response is recorded using a guarded finalization RPC. If finalization fails after provider success, the API warns that the action may have succeeded and must not be retried.
- Added stale-claim reconciliation: `running` attempts older than two minutes become `unknown` when the owner/admin proposal inbox is loaded. This avoids re-running a side effect after a process crash; the owner/admin must reconcile the outcome with the provider.
- Updated the Agent Playground with a separate “Approved action proposals” panel and explicit “Execute once” confirmation. Already-claimed, expired, succeeded, failed, or unknown proposals cannot be executed again from the UI.
- Added regression tests and production invariant checks for the atomic claim, scope/hash checks, schema revalidation, one-time execution, ambiguity handling, and stale-claim reconciliation.

Safety qualification: this is an **at-most-once application invocation** design, not a claim that the three providers offer a shared idempotency guarantee. An interrupted request may never reach the provider, or may succeed remotely without a recorded response. LaylaFlow intentionally marks such cases `unknown` and does not retry them automatically. Provider-specific idempotency keys and live concurrency/crash testing remain desirable before broad production enablement.

Verification for this pass: `node scripts/verify-production.mjs` passed all static production invariants; TypeScript `transpileModule` syntax checking covered 239 `.ts`/`.tsx` files with zero syntax diagnostics. The archive has not yet been certified by Bun tests, dependency-aware semantic typechecking, a Next.js production build, live migration/RLS tests, or real provider calls. The migration has not been applied to a live database.

Latest repository inventory after one-time agent action execution work: 239 TypeScript/TSX source files, 62 API route files, 36 SQL migrations, and 35 Bun test files.


## Continued implementation — durable agent action execution ledger (migration 0037)

- Added `0037_agent_action_execution_ledger.sql`, a metadata-only event ledger for claimed, succeeded, failed, unknown, and interrupted execution states.
- Replaced the claim, finish, and stale-reconciliation RPC definitions so ledger events are written transactionally alongside proposal state transitions.
- Extended the owner/admin proposal list API with a bounded, organization-scoped query for execution events. It returns only event metadata and does not return private action payloads or provider response bodies.
- Added an execution audit timeline to the Agent Playground and regression coverage in `41-agent-action-execution-ledger.test.ts`.
- The work is source-only. No Supabase connection was used and no migration was applied to a live database.
- Verification target: static production verifier, syntax transpilation, smoke assertions, and ZIP integrity. Live PostgreSQL/RLS/transaction semantics, Bun tests, semantic typecheck, production build, and real provider behavior remain unverified in this environment.

Latest repository inventory after migration 0037: 240 TypeScript/TSX source files, 62 API route files, 37 SQL migrations, and 36 Bun test files.

## v18 continuation — organization AI token budgets (migration 0039)

### Implemented
- Added `supabase/migrations/0039_ai_usage_budgets.sql` with per-organization daily limits, run reservations, a lock-serialized reservation RPC, a usage-summary RPC, and guarded reservation finalization. Direct `anon` and `authenticated` table/function access is revoked; service-role grants are explicit.
- The AI Agent run route reserves `maxTokens × maxIterations` before invoking the model. Requests that exceed the daily cap are blocked before provider execution. Successful runs reconcile reserved tokens to reported actual usage. Failed/ambiguous runs retain their conservative reservation for the UTC day.
- Added owner/admin-only `/api/v1/ai/governance` GET/PUT endpoints and a first-class AI Governance page to set the daily token cap and inspect used/reserved and remaining tokens.
- Added `src/__tests__/43-ai-governance-budget.test.ts` and production verifier checks. Generated OpenAPI inventory now contains 64 paths / 91 operations.
- Cleaned the duplicate `schedules` scope declaration in the service API token type union.

### Verification
| Check | Result |
|---|---|
| `node scripts/verify-production.mjs` | Passed, including AI budget invariants |
| OpenAPI `--check` | Passed — 64 paths, 91 operations |
| TypeScript/TSX syntax transpilation | Passed — 250 files, zero syntax diagnostics |
| Bun test suite | Not run; Bun unavailable |
| Semantic TypeScript typecheck | Not verified; dependencies/type declarations unavailable |
| Next.js production build | Not run; dependencies unavailable |
| Migration/PostgreSQL concurrency tests | Not run; no database connection used |
| Live Supabase/provider calls | Not run; no live connection used |

### Known limits
- The budget currently governs Agent Playground runs only. Workflow AI nodes, RAG queries, workflow generation/explanation/debugging, and other model-backed endpoints are not yet charged against this shared budget.
- The cap is measured in tokens, not currency; provider/model-specific price accounting and alerts remain open work.
- Failed or ambiguous runs conservatively retain the full reservation until the UTC day rolls over. This avoids silently freeing budget after uncertain provider usage but can temporarily reduce availability.
- Migration 0039 is source-only and has not been applied to live Supabase. Do not treat this archive as release-certified without applying migrations in a disposable test environment and running the full dependency-aware CI suite.

## Continued implementation — workflow execution AI node budgets (source-only v20)

- Extended migration 0039's shared organization token ledger to workflow execution nodes `ai_agent`, `openai_completion`, and `rag_query`, including legacy knowledge-base nodes.
- Workflow execution reserves estimated prompt/context plus output allowance before provider invocation. Exhausted budgets and reservation failures fail closed before model execution.
- Successful nodes reconcile reported usage where available; when the node/provider does not expose usage, the full reservation is charged conservatively. Failed/interrupted calls retain the reservation for the UTC day.
- Added helper functions, regression contract checks, and production verifier invariants.
- Verification: `node scripts/verify-production.mjs` passed; OpenAPI `--check` passed (64 paths / 91 operations); syntax transpilation passed for 250 TypeScript/TSX files with zero syntax diagnostics; ZIP integrity passed.
- Limitations: custom connector/integration model calls may still bypass this ledger; estimates are approximate and the feature is token-based, not monetary cost accounting. Bun suite, semantic typecheck, production build, PostgreSQL/RLS/concurrency tests, and provider integration remain unverified. No live Supabase connection or migration application occurred.

## Continued implementation — versioned AI USD cost accounting and provider coverage (source-only v23)

- Added the reviewed pricing catalog `src/services/ai-pricing.ts` and documentation `docs/AI_PRICING_CATALOG.md`. Estimates use exact model IDs, provider-reported input/output/embedding usage, and context-tier rates where published. Costs are stored as integer micro-USD with a per-run catalog version; unknown models and missing usage remain explicitly unpriced.
- Added migration `0041_ai_cost_accounting.sql` with atomic cost/token finalization, explicit cost states, and daily priced/unpriced run summaries. Extended the AI Governance API and UI to display estimated cost, token breakdowns, catalog version, and unpriced usage.
- Extended budget enforcement to knowledge-base embedding ingestion, native OpenAI/Anthropic integration operations, and recognized first-party OpenAI/Anthropic calls through custom REST connectors. Missing provider usage retains the reservation rather than charging zero.
- Added model compatibility mapping for retired/deprecated provider IDs, updated model selectors/defaults, and removed unsupported sampling settings from current Claude requests.
- Added `src/__tests__/45-ai-cost-accounting.test.ts` and standalone `scripts/test-ai-pricing.cjs`; the latter is included in the CI command.
- Verification actually run: production static verifier passed; OpenAPI check passed at 64 paths / 91 operations; 11/11 standalone pricing/model assertions passed; TypeScript/TSX syntax transpilation passed for 254 files with zero syntax diagnostics.
- Release blockers remain: dependency-aware `tsc --noEmit` could not complete because project dependencies and types are absent; the attempted npm install timed out. Bun tests, lint, Next.js build, PostgreSQL migration/concurrency tests, and provider sandbox tests were not run. No live Supabase connection or migration application occurred.
- Estimates are not invoice reconciliation: cache modifiers, processing tiers, regional uplifts, negotiated discounts, tool fees, taxes, and arbitrary third-party gateways are not fully priced. Do not represent estimates as provider-billed totals.

## v24 — cache-aware AI cost accounting

Added migration `0042_ai_cache_cost_accounting.sql` and `finalize_ai_run_cost_v2` to persist provider-reported cache token categories atomically with standard token usage and estimated USD cost. Added explicit cache rates for supported OpenAI/Anthropic model IDs, long-context cache rates where published, and fail-closed `usage_incomplete` accounting when cache-write lifetime details are ambiguous. Cache usage is propagated through direct AI routes, agent runs, workflow AI nodes, native integrations, and recognized AI custom REST calls. The governance history now shows cache token counts. Runtime pricing/cache tests pass 25/25 and static production verification passes; full CI and local PostgreSQL integration remain unrun because dependencies and database tooling are unavailable in this environment. No live Supabase connection or migration was used.
