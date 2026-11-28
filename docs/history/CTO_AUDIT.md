# LaylaFlow AI — CTO Codebase & Competitive Product Audit

**Audit date:** 27 October 2026  
**Scope:** Repository-level static review of application architecture, API inventory, worker/runtime services, integrations, AI/RAG paths, database migrations, UI navigation, test strategy, deployment configuration, and competitive product positioning.  
**Decision:** **Promising early-stage workflow platform; not yet competitive with mature automation platforms on breadth, governance, agent execution, or independently demonstrated production reliability.** Do not try to close every feature gap at once. Complete the release gates first, then focus on a narrow, defensible workflow category.

## 1. Executive assessment

LaylaFlow is not a blank-slate prototype. The code has a credible foundation: 57 API route files, 31 database migrations, a React Flow editor, workflow version snapshots and rollback, Supabase tenant scoping/RLS, encrypted credentials, OAuth, a BullMQ/Redis worker, DAG validation, execution/node persistence, webhook idempotency, schedules, custom REST connectors, RAG, AI workflow drafting/explanation/diagnosis, and approval-node runtime support.

The primary problem is **product completeness and proof of reliability**, not an absence of architecture. A few advertised capabilities are only metadata or partial foundations rather than complete end-user features. The highest-leverage work is to make the platform's automation runtime, app-event triggers, AI tool execution, approval workflow, and operations story real and testable before chasing connector-count parity.

### Repository snapshot

| Area | Observed baseline |
|---|---|
| TypeScript / TSX source files | 221 |
| API route files | 57 |
| SQL migrations | 31 |
| Bun test files | 28 |
| Built-in workflow executor registrations | 20 |
| Modules in the unified native connector registry | 13 |
| Main application pages handled by the shell | 10 user-facing workspace/auth pages, plus detail states |
| Browser E2E / dependency-aware test status | Not verified in this environment |

Counts describe this checkout and are not a measure of feature quality. A connector module can contain several operations, while a catalogue entry is not proof that all of its actions or triggers execute end to end.

### Existing strengths to preserve

- **Tenant security foundation:** API handlers validate Supabase JWTs and resolve current active organization membership from database state rather than trusting stale role claims. Resource projections are explicit and tenant-scoped; RLS and service-role RPC hardening are represented in migrations.
- **Secret handling:** credential encryption, secret redaction, provider credential type checks, redirect-safe provider HTTP helpers, bounded request/response bodies, and URL/SSRF checks exist.
- **Workflow integrity:** DAG/schema validation, immutable execution definition snapshots, workflow versions, approval gates in AI-generated drafts, retry/schedule idempotency, execution leases, node checkpoints, and pending-execution recovery exist.
- **Useful foundations for a differentiated product:** custom REST connectors, a visual DAG canvas, knowledge-base/RAG support, AI workflow drafts, execution explanations, and AI-assisted debugging.

## 2. Priority findings

Severity reflects product/release risk, not proof of an exploitable production incident.

### P1 — Release and reliability gates

#### FP-01. Worker lease heartbeat did not inspect resolved RPC failures — **fixed in this audit pass**

**Evidence:** `src/services/execution-worker.ts`, `heartbeat_execution` monitor; `supabase/migrations/0014_execution_leases.sql` returns a boolean from the heartbeat RPC.

The previous monitor only handled thrown/rejected promises. Supabase/PostgREST commonly resolves an RPC call as `{ data, error }`, and the database function returns `false` when the worker no longer owns the execution lease. That left the worker unaware of a lost lease. The code now checks `error` and `data !== true`, aborts execution-scoped work, and uses the lease-guarded failure update. A regression contract and `verify-production` invariant were added.

**Remaining limitation:** abort signals are cooperative. An external API call that has already committed a side effect may not be reversible. The live lease-loss/fault-injection test remains outstanding; a static contract check is not proof of safe behaviour under real network partitions.

#### FP-02. Execution recovery is checkpointed, but external side effects are not universally exactly-once — **design requirement**

**Evidence:** `src/services/execution-engine.ts`, `src/services/execution-worker.ts`, `src/services/connectors/registry.ts`, and migrations `0014`, `0017`, `0030`, `0031`.

LaylaFlow persists execution and node state and deliberately avoids automatically rerunning a side-effecting node when a prior worker appears to have crashed mid-node. This is a sensible safety posture. However, the platform cannot know whether an external provider performed a write if a connection dies between the provider committing and LaylaFlow persisting success. The generic HTTP node adds an idempotency header for selected methods, but that does not guarantee the external service honors it; the native connector registry does not expose a uniform idempotency/compensation contract.

**Recommendation:** explicitly document delivery semantics as **at-least-once where provider idempotency is supported, otherwise ambiguous side-effect recovery requiring operator review**. Add per-operation idempotency keys, retry policy, timeout, rate limit and compensation metadata; persist external request identifiers; expose an “ambiguous outcome” run state; and test crash points around every side-effect boundary. For long-running agent/workflow use cases, compare the runtime against a durable-execution engine instead of assuming database checkpoints alone provide full replay semantics.

#### FP-03. Native integration triggers are advertised, but a provider-trigger runtime is missing or incomplete — **P1**

**Evidence:** `src/services/connector-sdk.ts` defines trigger catalog entries for apps such as Slack, Gmail, Airtable, Stripe, HubSpot, Google Sheets, Notion, Twilio, GitHub, and Salesforce. A repository search found no runtime use of the manifest’s `.triggers` metadata or provider-specific polling/subscription/event-dispatch service. The executable trigger paths currently centre on manual/API starts, generic webhooks, and schedules.

**Impact:** “New email”, “payment succeeded”, “new CRM record”, and similar catalogue concepts are not equivalent to operational triggers. This is a core automation-platform capability, because event-driven workflows remove the need for users to build their own polling and webhook infrastructure.

**Recommendation:** build a unified trigger interface with provider-specific webhook subscriptions where available, polling cursors where necessary, signature verification, dedupe keys, renewal/reconciliation, rate limits, event samples, and a UI for test events. Start with the 5–8 event triggers that match the chosen customer segment; do not present a trigger as live until the full lifecycle is implemented and tested.

#### FP-04. The AI agent API has no tools wired into its run loop — **P1 product gap**

**Evidence:** `src/app/api/v1/ai/agent/run/route.ts` calls `createAgentRun(...)` with `tools: []` unconditionally. The agent runner is not referenced by a user-facing page in `src/components`; its configuration accepts a caller-supplied provider key, while the run route does not resolve a project credential or platform-configured default for the request.

**Impact:** the route can run text-generation logic, but it cannot act through integrations from that request path. A loop capped by `maxIterations` is not a functional business agent unless a secure tool broker, permission model, audit history, and action outcomes are connected.

**Recommendation:** introduce a server-side tool broker (not arbitrary client-submitted functions) that exposes only operations allowed for a specific user, organization, project, and agent. Require typed input/output schemas, explicit connector/credential scope, per-tool budget/timeouts, complete tool-call logs, prompt-injection controls on retrieved content, and human approval for high-impact writes. Build an agent workspace with test runs and persisted session/run history after the execution and policy model is sound.

#### FP-05. Production release confidence is not established — **release blocker until CI/integration gates run**

**Evidence:** `package.json` defines a full CI sequence (`verifyProduction`, ESLint, `tsc --noEmit`, Bun tests and build) and `scripts/e2e-smoke.mjs` provides a server-level smoke test. This audit environment does not have Bun or project dependencies installed, a working production Supabase/Redis integration environment, or repository Git metadata. Thus the configured build, full test suite, database migrations, queue recovery, and production E2E were not executed here.

**Recommendation:** require a green locked-dependency CI build, migration tests against a clean database and previous schema, RLS/tenant isolation integration tests, real Redis/BullMQ failure-injection, OAuth/provider contract tests, and browser-level critical-path E2E before release. Capture test coverage and run dependency/SAST/secrets scanning in CI. Keep `verifyProduction` guards, but do not use source-string checks as substitutes for runtime tests.

### P1 — Product gaps that block meaningful differentiation

#### FP-06. No first-class approval inbox despite approval-node APIs/runtime

**Evidence:** approval endpoints exist at `src/app/api/v1/approvals`, `src/services/execution-engine.ts` can pause an execution on `human_approval`, and the canvas can configure an approval node. The main sidebar/shell has no approvals page or inbox component.

**Impact:** approval is a useful safety control, but users need a way to find pending requests, review the exact proposed action and inputs, approve/reject with a reason, see expiry/owner status, and return to the resumed execution. An API-only approval path is insufficient for a business user.

**Recommendation:** add an approval inbox and email/Slack notifications, exact action preview, immutable approver/decision timestamp, optional multi-approver rules, escalation/expiry policy, and separation-of-duties checks. Approval must bind to the frozen action payload/version that will execute, not a mutable canvas draft.

#### FP-07. Integration breadth and operational depth lag mature platforms

**Evidence:** `src/services/connectors/registry.ts` currently registers 13 native connector modules (Airtable, Stripe, HubSpot, Google Sheets, Notion, Twilio, GitHub, S3, Salesforce, SendGrid, OpenAI, Slack and Gmail variants) plus custom REST connectors. The connector SDK has catalogue metadata beyond the executable native registry.

**Impact:** connector count by itself is not the product, but buyers evaluate whether the exact trigger/action, OAuth scopes, pagination, rate limits, retries, and error paths for their business apps are reliable. Current operation depth is uneven and app-event triggers are the larger gap.

**Recommendation:** publish a verified support matrix per connector (real operations, event triggers, auth method, pagination, rate-limit handling, tests, known limits). Use customer demand and workflow templates to select an initial 20–30 deeply supported connectors. Add a versioned connector SDK, contract-test kit, example connectors, publish/review lifecycle, health metrics, and later a partner marketplace. Prioritize quality and trigger completeness over a large “live” catalogue.

#### FP-08. API documentation and developer access are incomplete

**Evidence:** `src/app/api/v1/docs/route.ts` serves a hand-authored OpenAPI object that documents only a subset of the API and omits schemas and many existing routes, including several AI, schedule, approval, custom-connector, conversation and template operations. API auth currently relies on user/session bearer tokens; there is no visible API-token/service-account management experience or developer portal in the application shell.

**Recommendation:** generate and validate OpenAPI from route contracts; document all request/response/error schemas, pagination, auth scopes, rate limits, idempotency and webhook signatures; add scoped project/service-account tokens with rotation and audit logs; then provide a client SDK and test workspace. Never make a service-role key or user session token the recommended server-to-server integration method.

#### FP-09. AI governance and cost controls (partially remediated in v23)

**Evidence at initial audit:** token usage was present in orchestration code, but durable organization cost accounting and consistent budget enforcement were absent.

**Current implementation:** per-organization daily token reservations cover Agent Playground, supported workflow AI nodes, RAG, workflow generation/explanation/diagnosis, knowledge-base ingestion, native OpenAI/Anthropic integration operations, and recognized direct OpenAI/Anthropic custom-connector endpoints. Migration `0041_ai_cost_accounting.sql` stores provider-reported input/output/embedding tokens, versioned standard-rate USD estimates in integer micro-USD, and explicit `priced`, `unpriced_model`, or `usage_incomplete` states. Retired provider model IDs are normalized to supported replacements before built-in metered calls, and the normalized model is used for reservation attribution.

**Remaining gaps:** estimates are not provider invoice reconciliation. Cache pricing, processing-tier uplifts, negotiated discounts, provider-side tool fees, other vendors, and arbitrary custom gateways are not fully priced. Budget alerts, prompt/version registries, systematic model evaluations, and a red-team/evaluation suite integrated into CI remain open. Preserve the untrusted-data boundary for retrieved documents and provider output.

#### FP-10. Enterprise governance exists as backend foundations, not a complete admin surface

**Evidence:** `audit_logs` and `src/services/audit-log.ts` exist and successful authenticated mutating API requests through `createHandlers` are logged. The workspace has owner/admin/member roles and organization settings. The app shell has no audit-log viewer/export, no SSO/SAML/OIDC enterprise setup, no SCIM lifecycle endpoint, no organization-wide connector allowlist/policy UI, and no project-level custom roles evident in the reviewed code. The codebase has environments and per-project variables but no visible Git-backed workflow promotion/diff experience.

**Recommendation:** build a filterable audit-event UI with export and retention settings; identity-provider SSO and SCIM; per-project roles/capability policies; approved-app allowlists; managed secret-provider integration (AWS/GCP/Azure/HashiCorp Vault); development/staging/production workflow promotion with code review and diffs; environment-scoped credentials; and data retention/export/delete controls. Use a durable transactional audit/outbox mechanism for security-critical events rather than relying solely on best-effort logging.

### P2 — Scale, usability, and expansion

#### FP-11. Operational observability is basic rather than incident-ready

**Evidence:** Pino logging and `/api/v1/health` exist. The reviewed dependencies/source do not show OpenTelemetry tracing/metrics integration or dedicated queue-lag, worker-saturation, provider-failure, per-workflow SLO, or LLM-cost dashboards/alerts.

**Recommendation:** instrument request → queue → execution → node → connector with a shared trace/run ID; export OpenTelemetry traces, metrics and logs; add queue age/lag, worker lease loss, retries, 429/provider failures, webhook delivery, schedule lateness, and AI cost metrics; define SLOs and alert thresholds. Add an operator UI for retrying dead-lettered tasks and examining ambiguous side effects.

#### FP-12. Workflow testing and debugging need a real pre-production loop

**Evidence:** execution history/detail and AI diagnosis exist, but there is no evident dedicated workflow test-run mode, fixtures/mocks, sample event replay UI, step-through debugger, or deployment diff/promotion flow. The current E2E script focuses on basic login/project/workflow create/read/update/run/delete behaviour.

**Recommendation:** add test fixtures and simulated trigger events; run a selected node with saved sample input and masked credential references; inspect typed outputs and downstream template previews; compare versions; replay frozen input in a safe environment; and offer dry-run/write suppression for supported connectors. Add provider-level contract tests so a connector's schema cannot drift silently.

#### FP-13. A generic internal table / state primitive is missing

**Evidence:** the schema contains specific domain tables for contacts and conversations, but the reviewed UI/API/schema does not show a generic user-managed table/database primitive for automation data and shared agent state.

**Recommendation:** after tenant isolation, retention and query limits are designed, add a first-class table/data-store feature with typed columns, CRUD/search, revisions and scoped permissions. It enables idempotency ledgers, human task queues and stateful automation without forcing every workflow to create an external database.

#### FP-14. SaaS usage, pricing enforcement and commercial operations are missing

**Evidence:** an organization `plan` field exists and there are general/per-user rate limits, but the reviewed code did not reveal subscription lifecycle, usage metering, quota enforcement by plan, invoice webhooks, or usage dashboards. Token usage is emitted by parts of the workflow/AI runtime but not consolidated into a billing ledger.

**Recommendation:** instrument usage first; define plan entitlements for executions, concurrency, AI spend, storage, retention, and integrations; enforce quotas in the durable write path; add billing portal/upgrade/downgrade handling, invoices and signed payment webhooks; and measure activation, time-to-first-success, successful runs, connector failures and workspace retention. Keep billing separate from the execution hot path with a reliable event ledger/outbox.

#### FP-15. The product needs a deliberate ICP and clearer differentiation

LaylaFlow currently spans a low-code workflow builder, AI agent runtime, RAG, generic REST connectors, templates, contacts/conversations and integrations. That breadth can be valuable, but is easy to under-deliver if each surface is only partly finished.

**Recommendation:** choose one initial ICP and workflow package—for example RevOps/customer support, finance ops, developer operations, or (if that matches the intended go-to-market) regional commerce and messaging workflows. Ship 5–10 end-to-end “golden path” workflows with tested triggers, validated credentials, approval steps, monitoring, templates and a clear ROI claim. Use those workflows to drive connector, agent, and data-store priorities.

## 3. Competitive benchmark (official product material checked 27 October 2026)

These are directional product comparisons. Integration counts are vendor-reported and not perfectly comparable: a catalogue app may have one operation or hundreds, and it does not prove equivalent implementation depth.

| Capability | LaylaFlow observed state | Market benchmark | Recommended response |
|---|---|---|---|
| App ecosystem | 13 native connector modules plus generic custom REST; connector catalogue metadata extends beyond the native registry | Zapier describes 9,000+ apps/actions and an SDK; Activepieces describes 760+ apps and exposes MCP. [Zapier](https://help.zapier.com/hc/en-us/articles/37518970271245-What-is-Zapier), [Activepieces](https://www.activepieces.com/docs/overview/welcome) | Build 20–30 well-tested connectors and a contributor SDK; focus on real trigger + action depth, not logo count. |
| AI creation | Workflow draft generation, explanation and execution diagnosis | Zapier supports AI steps/agents and MCP; Activepieces can build flows/agents from chat and exposes management through its MCP server. [Zapier](https://help.zapier.com/hc/en-us/articles/37518970271245-What-is-Zapier), [Activepieces MCP](https://www.activepieces.com/docs/mcp/overview) | Finish tool-enabled, permissioned agents; add safe workflow editing, test runs, prompt/version evaluation and traceable tool calls. |
| Runtime reliability | BullMQ/Redis, leases, checkpoints, retries/replay, schedule/webhook idempotency; side-effect recovery is cautious | Temporal sets a higher bar with durable event history and replay-based crash recovery, activity retry/timeout policies and long waits for human approval. [Temporal durable AI](https://docs.temporal.io/ai), [Temporal tasks](https://docs.temporal.io/tasks) | Formalize side-effect semantics, use idempotency keys for every supported write, improve recovery observability and fault-injection coverage. |
| Enterprise audit/observability | Audit table/service and execution details; no reviewed audit viewer or telemetry export | n8n markets identity-tied audit trails, per-step inputs/outputs, agent tool traces, insights and log/metric streaming; Make has organization/team audit logs. [n8n Enterprise](https://n8n.io/enterprise/), [Make audit logs](https://help.make.com/introducing-audit-logs) | Add audit UI/export, retention, OTEL, execution SLO dashboards and incident runbooks. |
| Enterprise identity/governance | Organization owner/admin/member; environments exist; no reviewed SSO/SCIM or Git-based promotion UI | Activepieces documents SSO/SCIM, roles, app allowlists, SIEM-streamable audit logs and embedded builder options; n8n documents enterprise SSO, environments/Git workflows and credential-vault integrations. [Activepieces](https://www.activepieces.com/docs/overview/welcome), [n8n Enterprise playbook](https://playbooks.n8n.io/enterprise-features) | After core runtime gates, add SSO/SCIM, least privilege, app policies, staged promotion and secret-manager integration. |
| Human-in-the-loop | Runtime node and APIs exist; no first-class inbox found in the app shell | Temporal supports durable workflows waiting for human approval; n8n shows agent tool and human-intervention history. [Temporal](https://docs.temporal.io/ai), [n8n](https://n8n.io/enterprise/) | Make approval a usable platform feature with queue, context preview, policy checks, expiry/escalation and immutable decision history. |
| Internal data/state | Domain tables for conversations/contacts; no generic workflow tables found | Activepieces explicitly positions Tables as shared data for agents and flows, also reachable through MCP. [Activepieces](https://www.activepieces.com/docs/overview/welcome), [Tables MCP](https://www.activepieces.com/mcp/tables) | Add an internal table primitive only after tenant, query, retention and access controls are defined. |
| API/developer platform | Static partial OpenAPI endpoint; no service-account/API-token UI or SDK evident | Zapier advertises an SDK and MCP for invoking app actions from agent clients. [Zapier](https://help.zapier.com/hc/en-us/articles/37518970271245-What-is-Zapier) | Complete OpenAPI, scoped service tokens, SDK, webhook verification docs and MCP server as a deliberate developer-access layer. |

### Competitive positioning recommendation

Do **not** attempt to out-Zapier Zapier on connector count immediately. A more defensible initial position is **secure, observable, approval-aware automation for a named business function**, with AI-generated drafts that are validated and testable. Once that product is reliable, expose the same execution/action layer to API, MCP and partner connectors.

If the intended market is Nigeria/Africa, consider validating demand for locally important messaging/payment/commerce integrations (for example WhatsApp Business, Paystack, Flutterwave and Africa's Talking) as a potential wedge; treat this as a market hypothesis to validate with customers, not an assumption about the user base.

## 4. Suggested roadmap and gates

### Phase 0 — Release confidence (next 1–2 weeks)

1. Run the complete locked-dependency CI and build; fix all lint/type/test/build failures.
2. Run migrations 0001–0031 on clean and upgrade-path databases; test RLS and organization/project isolation with multiple real test tenants.
3. Add real worker failure-injection cases for Redis disconnect, worker kill before/after queue publish, lease loss, ambiguous provider result, duplicate schedule occurrence, and concurrent retry requests.
4. Validate provider-side idempotency behaviour for each side-effecting connector; document operations that require manual review after a crash.
5. Perform secrets, dependency, SAST, SSRF and LLM prompt-injection red-team scans; establish backups and run a restore drill.

**Exit gate:** release pipeline demonstrates the above on CI and staging; no critical/high findings remain without an explicit owner and mitigation.

### Phase 1 — Make the core automation product real (weeks 2–6)

1. Finish the approval inbox and decision lifecycle.
2. Implement provider-event triggers for the highest-value connectors, including webhook/polling lifecycle and replayable test events.
3. Build the secure agent tool broker and a user-facing agent test/run UI; wire real tools with least privilege and approval policies.
4. Add workflow testing with fixtures, schema previews, dry-run and version diffs.
5. Add a verified connector support matrix and provider contract tests.

**Exit gate:** a new customer can connect an app, receive a genuine provider event, run a workflow with a human approval, inspect the trace, and safely recover from a failed run end to end.

### Phase 2 — Make it operable and sellable (weeks 6–12)

1. Add OpenTelemetry, queue/worker dashboards, alerts and incident workflows.
2. Complete OpenAPI, server-to-server auth, service accounts and SDK foundations.
3. Add usage/cost metering, budget caps, plan entitlements and billing integration.
4. Add audit UI/export, scoped roles, app allowlists and environment promotion.
5. Select the first 20–30 connectors from ICP evidence; publish an SDK and certification guide.

### Phase 3 — Enterprise and ecosystem (months 3–6)

1. SSO/SCIM, secret-manager integrations, compliance exports, configurable retention and data deletion.
2. MCP server with read-only discovery by default and granular opt-in write tools, OAuth, project policy enforcement, and complete action audit logs.
3. Internal Tables, multi-approver policies, failure compensation/saga patterns and advanced concurrency controls.
4. Template marketplace, connector partners, embedded builder/API for customers who want to embed automation.
5. Formal SLOs, backup/restore and disaster-recovery exercises, scale tests and, if demand warrants, multi-region strategy.

## 5. Additional security and architecture work

- **SSRF and egress:** the URL safety module blocks many private/reserved targets, but DNS rebinding is not fully solved by validation alone. Production outbound traffic should also pass through an egress policy/proxy or use DNS resolution pinning with connect-time address validation.
- **LLM/RAG trust boundary:** keep retrieved documents, external API responses and model-generated values as untrusted input. Add adversarial retrieval tests, tenant isolation tests for every vector query, data retention/deletion tests and budget controls.
- **Tenant boundary regression:** retain explicit organization/project checks even with RLS/service-role database calls. For every new route/RPC, test cross-org IDs and privilege changes after a token was issued.
- **Database changes:** add migration smoke tests and rollback/compatibility notes; run static migration-order checks but also execute SQL against PostgreSQL in CI.
- **Audit quality:** log actor, tenant, resource, action, before/after summary (redacted), request/run correlation ID, timestamp, and outcome. Never serialize secret material or unbounded payloads into audit events.
- **Graceful operations:** exercise SIGTERM/draining, queue reconnect, worker restart, schedule fencing, stuck execution cleanup, credential rotation, Redis failover, and Postgres outage paths under staging load.

## 6. Verification status and limits

**Verified in this review environment:** source/file inventory; inspection of key worker, execution engine, API auth/access helper, connector registry, AI routes, frontend shell/navigation, migrations and package scripts; external review of official competitor documentation; `node scripts/verify-production.mjs` after the heartbeat and agent API validation fixes; TypeScript syntax transpilation across all 221 TS/TSX source files with zero diagnostics; archive integrity after packaging.

**Not verified:** full Bun test execution, dependency-aware TypeScript typecheck, Next.js production build, ESLint over all dependencies/configuration, SQL migrations against live PostgreSQL/Supabase, Redis/BullMQ failure-injection, OAuth/provider calls, browser E2E, performance/load tests, dependency vulnerability scan, or an independent security penetration test. Bun and `node_modules` are not installed in the review checkout, and no production credentials/services are configured.

This is a code-backed static CTO audit and competitor benchmark—not a certification or claim that every path was executed at runtime. Every P1 runtime/security item should be closed by a reproducible test, not a source comment alone.

## 7. External reference material

- Zapier, *What is Zapier?* (updated recently; vendor product documentation): https://help.zapier.com/hc/en-us/articles/37518970271245-What-is-Zapier
- Activepieces, *Welcome / product building blocks* (vendor product documentation): https://www.activepieces.com/docs/overview/welcome
- Activepieces, *MCP Server*: https://www.activepieces.com/docs/mcp/overview
- Activepieces, *Tables MCP*: https://www.activepieces.com/mcp/tables
- n8n, *Enterprise*: https://n8n.io/enterprise/
- n8n, *Enterprise Features Playbook*: https://playbooks.n8n.io/enterprise-features
- Make, *Introducing Audit Logs*: https://help.make.com/introducing-audit-logs
- Temporal, *Durable AI*: https://docs.temporal.io/ai
- Temporal, *Tasks / replay behavior*: https://docs.temporal.io/tasks
- AWS Prescriptive Guidance mapping OWASP LLM Top 10 (2025): https://docs.aws.amazon.com/prescriptive-guidance/latest/agentic-ai-security/owasp-top-ten.html


## Post-audit implementation update — transactional human approvals

The following vertical slice has since been implemented in the working tree; this updates the code state, not the independent verification status:

- A first-class owner/admin Approval Inbox with pending items, decision history, action preview metadata, decision notes, explicit confirmation, and refresh/error states.
- Server-side role enforcement for listing and resolving approvals.
- Migration `0032_transactional_human_approvals.sql` adds transactional RPCs for creating a pause, resolving a decision, and expiring overdue approvals. Approval creation persists the approval row, waiting node checkpoint, and waiting execution state in one transaction.
- Rejection and expiry stop the execution as `cancelled`; they do not enqueue the execution for resume, preventing downstream side-effecting nodes from running after a rejection/expiry.
- Worker recovery now ignores executions already waiting for approval and can republish a pending execution when its prior BullMQ job has completed.
- Added source-contract regression checks and a real in-memory queue test for re-publishing a completed job.

Verification: production static verifier passed; TypeScript/TSX syntax transpilation passed for all 226 files. The environment does not contain Bun, project dependencies, or PostgreSQL tooling, so the Bun suite, semantic typecheck, Next.js build, SQL migration execution, and live Supabase/Redis concurrency tests remain unverified. Do not treat this feature as independently production-certified until those release gates pass.

## Post-audit implementation update — provider-aware webhook triggers

A first native provider-event ingress path now supports Stripe webhook signatures, timestamp replay protection, configurable event-type filters, and automatic Stripe event-ID deduplication through the existing durable webhook-delivery ledger. Generic HMAC endpoints are preserved. Provider secrets are encrypted and not returned after creation. The public ingress path was normalized to match stored endpoint paths and a Next.js dynamic route was added so `/api/webhooks/{path}` requests actually reach the handler. A first-class Webhook Triggers UI now creates and manages generic/Stripe endpoints with owner/admin mutation controls.

This is an initial Stripe inbound-webhook slice, not a claim that polling triggers, provider subscription lifecycle management, or all catalogue triggers are implemented. Migration `0033_provider_webhook_triggers.sql` must be applied before deployment; live provider and database integration tests remain required.

## Post-audit implementation update — read-only AI agent tools

The AI Agent Playground now connects to the ReAct endpoint, and the endpoint can construct server-side tools from explicitly selected, valid credentials scoped to a project in the caller's organization. An allowlist currently exposes read-only operations for Airtable, Stripe, Google Sheets, Gmail, Notion, and GitHub. The server rejects client-defined tool functions, validates tool schemas, rechecks credential project/provider/validity before execution, bounds tool arguments/results and total calls, redacts secret-like result fields, and emits structured operation logs. The response exposes final answer and action summaries rather than the internal `thought` field.

This does not yet enable agent writes: send/create/update/delete/charge operations remain unavailable until the approval lifecycle and a durable action audit trail are integrated. The provider key in the playground is bring-your-own-key and is not persisted. Full Bun tests, semantic typecheck/build, and real provider integration tests remain release gates.

## Post-audit implementation update — execution observability

The execution detail page now fetches its own durable execution and node-run records instead of relying solely on potentially stale client state. It maps persisted snake_case rows into the frontend model, refreshes active executions every three seconds, provides a manual refresh control, and cleans up its polling timer. The node-log API now validates and bounds pagination, filters by a validated node status, returns pagination metadata, and retains execution-organization authorization and sensitive-field redaction. The waiting node status is represented in the UI for approval checkpoints.

Static production invariants and syntax transpilation passed after this pass. Full Bun tests, semantic typecheck, build, and live service tests remain release gates.


## Post-audit implementation update — durable AI agent audit history

Migration `0034_durable_agent_run_audit.sql` adds durable metadata-only run and tool-attempt history. The run endpoint writes a lifecycle record, tool execution writes a record before invoking the provider, and the new history API scopes results to the live organization (members see their own runs; owners/admins see organization history). The playground now shows recent run and tool statuses. Prompts, model reasoning, API keys, tool arguments, and tool outputs are deliberately excluded. Direct browser-role table privileges are revoked. This implementation still requires migration application, live RLS/API tests, semantic typecheck, and a production build before release certification.

Verification update for durable agent audit/history pass: `node scripts/verify-production.mjs` passes with the new migration, audit-before-provider, history scoping, and UI wiring invariants. A TypeScript `transpileModule` syntax pass covered all 234 `.ts`/`.tsx` files with zero syntax diagnostics. Bun tests, semantic typecheck, Next.js build, migration execution, RLS tests, and live provider calls remain unverified. Current inventory: 234 TypeScript/TSX files, 59 API route files, 34 migrations, and 33 Bun test files.


## CTO update — proposal-only agent write lifecycle

A small allowlist of write operations now produces immutable human-review proposals rather than executing external side effects. Proposal records are tenant/project/run/credential scoped, private to the service role, and store a PostgreSQL-computed SHA-256 payload digest. A database trigger protects payload, digest, scope, operation, title, and summary. Owner/admin decision APIs bind the decision to the digest and use a transactional RPC; list responses expose only a secret-redacted action preview to owner/admin reviewers, so the reviewer can inspect what they are authorizing without seeing secret-like fields. The AI Agent Playground can review pending proposals and prominently states that approval does not execute them.

This is intentionally not a live write executor. No external provider calls are made from proposal tools or decision RPCs. A future executor must recheck credential/project scope, bind execution to the immutable digest, use provider-specific idempotency where available, and reconcile ambiguous outcomes after crashes before writes can be enabled.

Static verification and TypeScript syntax checks are being rerun for this pass. The migration has not been applied to a live database; Bun tests, semantic typecheck, build, and live RLS/provider behavior remain unverified. Current source inventory: 237 TS/TSX files, 61 API routes, 35 SQL migrations, 34 Bun test files.

## CTO update — approved agent action execution and ambiguity handling (migration 0036)

The proposal-only lifecycle now has a separate owner/admin execution endpoint. The database claims an approved and unexpired proposal exactly once under a row lock, recomputes the SHA-256 from the stored JSONB payload, and rechecks tenant/project/credential validity before returning the private payload to the service-role API. The route validates the operation against a small server-side allowlist and rechecks the argument schema before calling the integration manager. The UI requires a separate explicit “Execute once” action after approval.

This must be understood as **at-most-once invocation**, not end-to-end provider idempotency. Provider errors and transport exceptions are conservatively recorded as `unknown`, not automatically retried. Stale `running` claims older than two minutes are reconciled to `unknown` on proposal inbox load. Provider response bodies are not exposed. A remote side effect may have happened even when LaylaFlow cannot prove its outcome, so owners/admins must reconcile `unknown` cases directly with the provider before taking further action.

Static production verifier passed, and TypeScript syntax transpilation reported zero syntax diagnostics across 239 `.ts`/`.tsx` files. Bun tests, semantic typecheck, production build, migration execution, database/RLS behavior, concurrency/crash behavior, and provider integration remain unverified. Current inventory: 239 TS/TSX files, 62 API routes, 36 migrations, and 35 Bun test files.


## CTO update — durable agent action execution ledger (migration 0037)

The latest source-only pass adds `agent_action_execution_events` and makes claim/finalize/stale-reconciliation functions append metadata-only ledger events transactionally. The owner/admin proposal inbox displays a bounded event timeline without exposing action payloads or provider response bodies. Direct `anon` and `authenticated` table access is revoked and RLS is enabled. No migration was applied to live Supabase.

Verification limitations remain: static checks cannot establish PostgreSQL runtime correctness, actual RLS behavior, concurrent transaction behavior, or provider-side outcomes. Bun tests, semantic typecheck, production build, live database migration, and provider integration were not run. Current inventory: 240 TS/TSX files, 62 API routes, 37 SQL migrations, and 36 Bun test files.

## Post-audit implementation update — scoped service API tokens (migration 0038)

A service-token vertical slice has been added locally:

- `api_tokens` stores a SHA-256 token digest, prefix, owner, organization, bounded scopes, expiry, last-use timestamp, and revocation timestamp. RLS is enabled and direct `anon`/`authenticated` table access is revoked.
- Owner/admin-only API endpoints list, issue, and revoke tokens. Issuance returns a cryptographically random token once; only its digest is persisted.
- The API authentication layer recognizes the `fp_live_` token format, validates expiry/revocation, rechecks live active organization membership, and updates last-use metadata.
- Service tokens are restricted to an explicit resource-prefix/method-to-scope map. Unknown routes—including token management, AI routes, and docs—are denied by default. Read and write scopes are distinct.
- A first-class API Tokens UI supports creation, expiration selection, granular read/write scope selection, one-time copy, status/last-used visibility, and revocation.
- Added scope regression tests and production verifier invariants; generated OpenAPI inventory now includes the new token routes.

Local verification: production static verifier passed; OpenAPI inventory check passed (63 paths / 89 operations); TypeScript/TSX transpilation reported zero syntax errors across 246 files; six direct runtime scope assertions passed. Full semantic typecheck/build and Bun suite could not run because dependencies and Bun are unavailable in this environment. Migration 0038 has not been applied to any database. API token behaviour still requires local PostgreSQL/Supabase integration tests, especially membership revocation, expiry, concurrent revocation, route-scope coverage, and rate limiting.

## Continued implementation — organization AI token budgets (migration 0039)

- Added an organization-level daily token cap and reservation ledger for Agent Playground runs. Reservation and usage summary are database functions; reservations take an organization budget row lock before checking current-day usage, preventing concurrent runs from independently spending the same remaining budget.
- Before invoking the model, the agent route reserves `maxTokens × maxIterations`, a conservative worst-case bound for the run. Exhausted budgets are denied before model execution. Successful runs reconcile the reservation to reported token usage; failed/ambiguous runs retain the reservation for the current UTC day instead of assuming no provider usage occurred.
- Added owner/admin-only GET/PUT governance endpoints and an AI Governance settings page with daily limit editing, used/reserved tokens, remaining budget, and the UTC-day semantics. Browser-role table access is revoked; the service role uses the RPCs.
- Added regression contract tests and static production verifier checks. Generated API inventory now reports 64 paths and 91 operations.

**Scope and release limitations:** this is token-budget enforcement for the Agent Playground route, not a complete AI cost platform. It does not yet account for dollar cost or all AI-powered workflow/RAG/generation routes; it depends on migration `0039` being applied through the normal reviewed migration process. No live Supabase connection or migration was used. Static verification and TypeScript syntax transpilation pass; Bun tests, semantic typecheck, Next.js build, and PostgreSQL concurrency/runtime tests remain unverified. Failed runs conservatively hold the reserved amount until the UTC day rolls over, which can temporarily underutilize a budget.

## Continued implementation — cross-route AI token budget enforcement (source-only v19 pass)

- Extended the shared organization token reservation ledger beyond Agent Playground to the RAG query, AI workflow generation, workflow explanation, and execution diagnosis routes. Each route reserves a bounded input estimate plus its output allowance before the provider call, blocks when the organization budget is exhausted, and reconciles successful calls to reported usage.
- Agent reservations now include an estimate for prompt and context tokens in addition to the maximum output budget. RAG reservations account for the pipeline's bounded retrieved-context size and include a conservative estimate for query-embedding tokens during reconciliation.
- Updated migration 0039 so reservation IDs are opaque text keys rather than foreign keys to `agent_runs`, allowing the same transactionally serialized ledger to cover non-agent AI operations. The migration remains local and unapplied.
- Updated AI Governance UI copy to state which endpoints are covered and explicitly identify uncovered in-workflow AI-node/provider paths and the lack of monetary cost accounting.
- Added cross-route budget contract tests and static verification checks.

Verification: production static verifier and OpenAPI `--check` pass; TypeScript/TSX syntax transpilation is being rerun for the full source tree. No Bun suite, dependency-aware typecheck, production build, SQL runtime/concurrency test, or live provider integration was run. No live Supabase connection or migration application was performed. Remaining gaps include workflow-node AI calls, some embedding/usage estimates, provider-specific dollar-cost accounting, and integration validation.

## v20 continuation — workflow execution AI node budgets

The shared organization AI token ledger now also governs model-backed workflow execution nodes. `execution-engine.ts` estimates prompt/context plus maximum output tokens and reserves the organization budget before executing `ai_agent`, `openai_completion`, and `rag_query` nodes (including legacy `ai_agent` nodes serialized with `knowledgeBaseId`). Exhausted budgets fail the node before provider invocation; ledger/database errors fail closed. Successful nodes reconcile provider-reported usage where available and conservatively charge the full reservation when usage metadata is absent. Failed or interrupted calls retain the reservation for the UTC day to avoid releasing potentially consumed budget.

Added pure estimation/usage helpers in `src/services/ai-budget.ts`, regression contract coverage in `43-ai-governance-budget.test.ts`, and production-verifier invariants. This expands coverage but does not mean every provider path is budgeted: AI operations hidden inside custom connectors or other integrations remain uncovered, and prompt token estimates are approximate. No live Supabase connection or migration application was performed.

Verification for v20: `node scripts/verify-production.mjs` passed; OpenAPI `--check` passed at 64 paths / 91 operations; TypeScript/TSX syntax transpilation covered 250 files with zero syntax diagnostics. ZIP integrity check passed. Bun tests, semantic typecheck, Next.js production build, and PostgreSQL/RLS/concurrency/runtime tests remain unverified. Do not treat this source archive as release-certified.


## v21 continuation — AI governance usage history

- Extended the owner/admin AI governance endpoint to return the latest 25 current-UTC-day reservations for the active organization. The query is explicitly tenant-scoped, date-bounded, newest-first, and capped; it does not expose reservation IDs.
- Added a recent-usage table to the governance settings UI with local-time display, reservation status, reserved tokens, and finalized token usage where available. The page now accurately describes supported workflow AI-node coverage and continues to distinguish token limits from currency-cost accounting.
- Added regression contract tests and static verifier assertions for tenant scoping, UTC-day bounds, response limits, and UI rendering.

This is a bounded admin visibility feature, not an AI cost ledger or full audit trail. Provider/model attribution and dollar-cost accounting remain open. The source change has not been verified against a live database; full Bun tests, semantic typecheck, production build, and PostgreSQL integration remain outstanding. No live Supabase connection or migration application was performed.

## v22 continuation — AI usage provider/model attribution

- Added local migration `0040_ai_usage_attribution.sql` with bounded `operation`, `provider`, and `model` metadata columns on the AI budget reservation ledger. It stores metadata only; prompt, response, credentials, and request bodies are not added to the ledger.
- The shared reservation service now sanitizes and persists attribution metadata before a provider call is allowed to proceed. If attribution persistence fails or the reservation row cannot be updated, the operation fails closed and the reservation remains conservatively charged.
- Labeled Agent Playground, RAG, workflow generation/explanation, execution diagnosis, and workflow AI-node reservations with operation/provider/model identifiers where available.
- Extended the organization-scoped governance history endpoint and settings UI to show operation, provider, and model for each of the latest 25 reservations.
- Added regression contract tests and production verifier assertions for bounded metadata, fail-closed attribution persistence, route labels, and tenant-scoped history.

Verification for v22: `node scripts/verify-production.mjs` passed; OpenAPI `--check` passed at 64 paths / 91 operations; TypeScript/TSX syntax transpilation covered 251 files with zero syntax diagnostics. Bun tests, semantic typecheck, Next.js production build, SQL runtime/concurrency tests, and provider integration remain unverified. No live Supabase connection or migration application was performed. Dollar-cost estimation remains intentionally unimplemented until pricing data can be versioned and provider usage is reliably attributed.


## Implementation update — 2026-10-29 (v23)

- Added `src/services/ai-pricing.ts` and `docs/AI_PRICING_CATALOG.md`: a reviewed, versioned, exact-model standard-rate catalog; long-context price tiers are applied where provider documentation specifies them. Unknown model IDs are explicitly unpriced.
- Added `src/services/ai-models.ts`: retired/deprecated OpenAI and Anthropic IDs are mapped to supported replacements for built-in AI execution. OpenAI/Anthropic model selectors now advertise current supported IDs rather than known-retired defaults.
- Added migration `0041_ai_cost_accounting.sql`: input/output/embedding usage and cost status, atomic finalization, daily cost aggregation, and catalog version persistence.
- Added metering around knowledge-base embeddings, native OpenAI/Anthropic connector calls, and recognized direct OpenAI/Anthropic requests made through custom REST connectors. Reservations occur before provider execution; missing usage retains the full reservation and does not invent a monetary amount.
- Added `src/__tests__/45-ai-cost-accounting.test.ts` and a standalone runtime pricing test script.
- Release limitations: full Bun suite, semantic typecheck with dependencies, Next.js production build, PostgreSQL migration/concurrency tests, and provider sandbox tests were not executable in this environment. No live Supabase connection or migration application was performed.


## v24 — provider cache usage accounting

Added cache-aware standard-rate cost estimation and persistence for supported OpenAI cached input and Anthropic cache read/write usage, with explicit unpriced handling when cache lifetime/rates are unavailable. This does not establish invoice reconciliation. Runtime pricing/static checks pass; full dependency-backed tests and local PostgreSQL integration remain release gates.

## v25 — actual provider invoice reconciliation (migration 0043)

The AI cost ledger now distinguishes standard-rate per-run estimates from actual provider invoice line amounts. Added `ai_provider_invoice_lines` with organization isolation, provider/invoice/line uniqueness, USD micro-dollar integer amounts, period metadata, optional model/usage quantity, and negative-credit support. An admin-only API validates a normalized CSV completely before calling a transactional, idempotent import RPC. The governance UI supports downloading a template, uploading invoice data, and reviewing actual-vs-estimated USD variance and unpriced-run counts by provider/billing period.

The normalized CSV contract is documented in `docs/AI_INVOICE_RECONCILIATION.md`. It accepts actual invoice amounts, including negotiated rates, processing tiers, third-party hosting charges, and credits when those appear in the source invoice; it does not invent rates or silently convert currencies. Actual totals remain separate from estimates and are not incorrectly allocated to individual runs. Added a disposable-database SQL regression script at `supabase/tests/0043_ai_provider_invoice_reconciliation.sql`, plus runtime CSV parser tests and production-verifier invariants.

Validation performed in this environment: standalone CSV runtime tests passed; standard AI pricing/cache runtime tests passed 25/25; strict semantic TypeScript check passed for the new dependency-free CSV parser; production static verification and generated OpenAPI check passed (65 paths / 93 operations). Full project semantic typecheck, Bun suite, lint, Next.js build, and PostgreSQL test script could not be run because project dependencies/Bun/PostgreSQL tools are unavailable and package registry DNS returns `EAI_AGAIN`. No migration was applied and no live Supabase connection was made. This pass provides an actual invoice reconciliation path, but does not claim request-level actual billing allocation or release certification.

## v26 — exact monetary serialization and display

A financial correctness issue was found in the v25 invoice reconciliation path: PostgreSQL `bigint` micro-dollar aggregates were converted to JavaScript `Number`, and the UI divided floating-point values to display USD. A large provider invoice total could exceed `Number.MAX_SAFE_INTEGER`, silently changing displayed totals or variance. Fixed the API contracts to serialize all estimated, actual, and variance micro-dollar amounts as base-10 decimal strings. Added `src/lib/money.ts` to parse, compare, and format those integer micro-dollar strings with `BigInt`; the governance UI no longer uses floating-point arithmetic for money. Added regression assertions for sub-dollar values, negative credits, values above the safe-integer boundary, exact comparison, and rejection of unsafe numeric inputs. CI now runs `scripts/test-ai-money.cjs`, and production verification asserts money values are not converted to `Number` at API boundaries.

Verification performed: standalone money runtime assertions passed (13); invoice CSV tests passed; AI pricing/cache tests passed (25/25); strict semantic TypeScript check passed for `src/lib/money.ts` and `src/lib/ai-invoice-csv.ts`; production static verifier passed; TypeScript/TSX syntax transpilation passed for 258 files with zero syntax diagnostics; OpenAPI inventory remains 65 paths / 93 operations. Full project typecheck, lint, Bun suite, Next.js build, and PostgreSQL migration tests remain unverified because dependencies and runtime tooling are unavailable in this environment. No live Supabase connection or migration application was performed.


## v27 — bounded invoice input, strict CSV parsing, and exact database JSON money

Found and fixed further correctness/security issues in the invoice and AI governance paths. The invoice CSV parser now rejects characters after a closing quote, quotes inside unquoted fields, timezone-less timestamps, invalid timestamp calendars, and malformed offsets; parser diagnostics are capped to avoid error-list amplification. Invoice uploads now read request bodies with a streaming byte ceiling before JSON parsing and reject invalid UTF-8.

Migration `0044` uses exact `numeric` aggregates internally and returns money as decimal text so PostgREST cannot serialize a large numeric as a JSON number that JavaScript rounds. Migration `0045` applies the same exact-text contract to the AI governance usage summary and recent per-run usage, replacing direct table selection for recent costs. Database regression SQL now checks aggregate totals above bigint range and preserves `9007199254740993` micro-USD through summary/recent-usage RPCs. Added local `supabase/config.toml`, a CI database-integration job that resets a disposable local Supabase database and runs the SQL regression script, and fixed CI triggers so release-readiness can run for tags/manual dispatch.

Validation in the editing environment: standalone CSV parser, bounded request-body, exact money, and pricing/cache tests pass; production verifier and OpenAPI check pass; changed-file syntax checks pass; Supabase TOML parses. The full project typecheck, ESLint, Bun suite, Next.js build, and SQL regression have not been executed here because dependencies/Bun/PostgreSQL/Docker are unavailable and npm registry DNS fails. The new CI database job is configured to execute the database tests on GitHub Actions, but its success must be observed there before claiming migration runtime validation. No live database was connected or migrated.

## v28 — stale running execution recovery and atomic node-start fencing

The core automation runtime had a durable recovery scan for `pending` executions, but no independent scan for durable records left `running` after a worker died and its queue job had already reached a terminal state. Such runs could remain stuck until the much slower cleanup timeout. Added a bounded stale-running scan to `execution-worker.ts` using a 120-second heartbeat/lease cutoff and deterministic recovery job IDs, independent of the original queue job ID.

Added migration `0046_atomic_stale_execution_reconciliation.sql`:

- `begin_node_execution` atomically checks the current worker lease, sets `current_node_id`, and inserts the running node record in one transaction. This closes a time-of-check/time-of-use window where a worker could pass a lease check, lose the lease, then insert a node and invoke a provider after another worker took over.
- `reconcile_stale_execution` locks the execution row and either returns `safe_to_resume` when there is no in-flight node, or transactionally marks running node(s) and the execution failed with `WORKER_CRASH_DURING_NODE` / `outcome=unknown`. This avoids blind retries of potentially completed external side effects.
- Both functions are revoked from browser roles and executable only by `service_role`.

The worker requeues stale running records using a separate recovery job ID. The normal claim RPC remains the final concurrency gate: if the old heartbeat has become fresh again, the recovery job cannot take the lease. A reclaimed execution resumes from durable success/skipped checkpoints only when the atomic reconciliation function confirms no node is in flight. A node left running is treated as an ambiguous provider outcome and requires explicit operator review/retry.

Added `src/__tests__/47-stale-execution-recovery.test.ts` and `supabase/tests/0046_stale_execution_recovery.sql`; wired the SQL test into the local `test:db` command and disposable Supabase CI job. The SQL test covers wrong-lease node start rejection, valid-lease node creation, checkpoint-safe resume, ambiguous in-flight-node failure, and lease-loss rejection.

**Verification performed in this editing environment:** `node scripts/verify-production.mjs` passed; OpenAPI `--check` passed (65 paths / 93 operations); TypeScript/TSX syntax transpilation passed for 260 files with zero syntax diagnostics; CI YAML parsed successfully with PyYAML. The Bun suite and SQL integration test were not run because Bun, `psql`, Supabase CLI, and Docker are unavailable in this environment. The SQL test is wired into CI but must actually pass in a disposable database before runtime correctness is certified. No live Supabase connection was made and no migration was applied to a live database.

## v29 — automation runtime validation, concurrent lease regression, and safe retry semantics

This pass stays focused on the workflow execution lifecycle rather than business-page work.

- Added a real two-process PostgreSQL concurrency regression script at `scripts/test-execution-lease-concurrency.sh`. It starts two independent `claim_execution` RPC calls against the same pending execution and asserts exactly one lease winner, one loser, and one persisted owner. The script is included in both the local `test:db` command and the disposable Supabase CI job.
- Expanded `supabase/tests/0046_stale_execution_recovery.sql` so the safe-resume case includes a durable successful condition-node checkpoint and context. The test asserts recovery preserves the selected branch/output rather than mutating the saved checkpoint. Existing SQL assertions cover wrong-lease rejection, atomic node-start fencing, ambiguous in-flight provider outcomes, and lost leases.
- Found that `retryable` was represented in node errors and `max_retries` was persisted, but the workflow engine did not implement a generic node retry loop. Added `src/services/safe-node-retry.ts` and integrated it into workflow execution. Automatic retries are deliberately limited to HTTP `GET`, `HEAD`, and `OPTIONS` nodes; `POST`/write/provider actions are not blindly repeated because timeout/5xx outcomes can be ambiguous. Retries are capped at three, use bounded exponential backoff, stop on cancellation, accumulate duration, and persist the actual retry count.
- Added `src/__tests__/48-safe-node-retries.test.ts` and dependency-light `scripts/test-safe-node-retry.cjs` runtime checks; wired the latter into the quality and release CI jobs. The production verifier now checks retry policy and concurrent lease test presence.

### Validation performed

- `node scripts/verify-production.mjs`: passed.
- `node scripts/generate-openapi.mjs --check`: passed (65 paths / 93 operations).
- Existing standalone AI pricing/cache tests: 25/25 passed.
- Existing invoice CSV, exact-money, and bounded-request-body runtime tests: passed.
- New safe retry runtime checks: 4 scenarios passed (successful retry, unsafe operation not retried, non-retryable error not retried, cancellation before retry).
- Strict isolated TypeScript check of `src/services/safe-node-retry.ts`: passed after fixing a generic interface/type error found during validation.
- TypeScript/TSX syntax transpilation: 262 files, zero syntax diagnostics.
- Shell syntax and CI YAML parsing: passed.

### Release gates not executed here

`bun test` could not run because Bun is absent; ESLint could not run because `eslint` is absent; full project typecheck reports missing Next.js/Node/Bun type dependencies; Next.js build could not run because `next` is absent; and `test:db` could not start because Supabase CLI and `psql` are absent (Docker is also unavailable). Therefore, the two-process PostgreSQL lease test and the SQL migration tests are wired into CI but have **not** been observed passing against a real disposable database in this environment. Do not treat these results as release certification. No live Supabase connection or migration application was performed.

## v30 — recovered-lease cleanup and realistic crash-recovery SQL coverage

A further lifecycle defect was found in migration `0046`: when a reclaimed execution contained an in-flight node, `reconcile_stale_execution` marked the execution failed and returned `ambiguous_failed`. The worker returns from that branch before entering its heartbeat/finally block, so the newly reclaimed `worker_lease_id` and `worker_heartbeat_at` remained on a terminal failed execution. The function now clears both lease fields in the same transaction that records the ambiguous failure.

The SQL integration test now exercises the actual reclaim lifecycle rather than calling reconciliation with the crashed worker's old lease: it invokes `claim_execution` using a new worker UUID, asserts the new lease was persisted, and then reconciles with that new lease for both safe checkpoint resume and ambiguous provider outcome. It also proves the old worker and an unrelated worker cannot reconcile after lease transfer, and verifies terminal ambiguous failures have no retained lease/heartbeat. The Bun contract test and `verify-production.mjs` now guard these invariants. CI's database job description explicitly lists invoice, stale-recovery, and concurrent-lease SQL tests.

### Validation performed in this environment

- `node scripts/verify-production.mjs`: passed, including the new recovered-lease cleanup invariants.
- `node scripts/generate-openapi.mjs --check`: passed (65 paths / 93 operations).
- Standalone safe retry runtime checks: 4 scenarios passed.
- AI pricing/cache runtime checks: 25/25 passed.
- Invoice CSV, exact-money (13 assertions), and bounded request-body (4 cases) runtime checks: passed.
- CI YAML and Supabase TOML parsing: passed.
- Concurrent lease shell script syntax check: passed.
- TypeScript/TSX transpilation scan: 262 files, zero syntax diagnostics (re-run after changes).

### Still not proven

I attempted `npm install --ignore-scripts --no-audit --no-fund --package-lock=false`, but it timed out and created no usable dependencies. A real `tsc --noEmit` run confirms the full project typecheck cannot resolve Next.js, Bun test types, Node types, and other package modules in this environment. Bun, ESLint, Next.js, `psql`, Supabase CLI, and Docker remain unavailable. Therefore the complete Bun suite, lint, production build, and PostgreSQL migration/concurrency tests are still not executed. The SQL test is now closer to the actual runtime lifecycle, but it must pass in the disposable PostgreSQL CI job before the recovery implementation is runtime-certified. No live Supabase connection was made and no migration was applied to a live database.

## v31 — lease-first validation of persisted workflow snapshots

A worker recovery dead-end was found: `execution-worker.ts` validated `workflow_definition` before claiming the execution. If a stale running execution had a missing or invalid snapshot, its failure update was guarded to `pending` because the worker had not claimed it; the stale execution therefore remained running and could be rediscovered indefinitely. The worker now claims and reconciles crash state before validating the snapshot. Invalid snapshots are failed with the current worker lease as a fence, and the failure update clears lease/heartbeat metadata atomically. A contract test and production-verifier invariants guard ordering and cleanup.

Verification in this environment: production verifier passed; OpenAPI check passed at 65 paths / 93 operations; safe retry runtime checks passed (4), AI pricing/cache tests passed (25/25), invoice CSV tests passed, exact money tests passed (13), bounded request-body tests passed (4), and TypeScript/TSX syntax scan covered 266 files with zero syntax errors. Bun tests, ESLint, full semantic typecheck, Next.js build, and PostgreSQL crash-recovery/concurrent-lease tests remain unverified. Do not treat v31 as release-certified. No live Supabase connection or migration application was performed.

## v32 — scheduled occurrence preservation on transient failure

The scheduler's generic catch path previously advanced `next_run_at` and cleared its claim for any error while processing a due schedule. If execution persistence failed transiently before an execution row was durably created, the due occurrence was silently skipped. The catch path now preserves the original occurrence and claim, allowing the existing five-minute stale-claim recovery to retry it. The deterministic `scheduleRunKey` still deduplicates cases where execution persistence succeeded before an error. The explicit inactive/invalid workflow branch remains a deliberate skip. Added a contract test and production-verifier checks.

Verification: production verifier passed; OpenAPI inventory passed (65 paths / 93 operations); safe retry checks passed (4), AI pricing/cache passed (25/25), invoice CSV passed, exact-money passed (13), bounded request body passed (4), and TypeScript/TSX syntax scan covered 267 files with zero syntax errors. Bun tests, lint, full semantic typecheck, Next.js build, and PostgreSQL integration tests remain unverified. No live Supabase connection or migration application was performed.

## v33 — webhook delivery publication ordering

Fixed a real race in `src/services/webhook-handler.ts`: executions were being published to the worker before webhook idempotency reservation attachment/finalization. The handler now persists without queue publication, finalizes the delivery reservation first, then publishes. Queue publish failures preserve the pending durable execution for the existing recovery scan rather than converting it to failed. Added a Bun contract test and production static-verifier assertions. Runtime/Bun/PostgreSQL CI remains required; this does not establish production readiness.

## v34 — durable queue publication recovery across trigger types

Expanded the durable enqueue fix beyond schedules and webhooks. `startExecution()` no longer marks an already-persisted execution failed or throws solely because queue publication failed. It returns the durable execution ID and leaves the row pending for the existing recovery scan. This avoids false-negative trigger responses that encourage duplicate caller retries and ensures recovery can see the execution. Added contract test and static verifier assertions. Full runtime and PostgreSQL integration tests remain required.

## v35 — in-memory queue idempotency parity

Fixed `src/services/queue-manager.ts`: memory fallback `enqueue()` previously appended duplicate jobs for repeated job IDs, unlike the Redis/BullMQ path. It now returns the existing job for an already-registered ID; deliberate recovery remains the responsibility of `requeue()`. Added a contract test and static verifier guard. Bun tests and full CI still need to run in the project environment.

## v36 — provider delivery IDs, queue-scoped memory identity, and cancellation lease release

Added stable delivery-ID recognition for common webhook provider headers and event ID fields after signature verification; intentionally did not hash payloads for deduplication because identical payloads can represent distinct events. Fixed an in-memory queue identity mismatch: job IDs are now keyed by both queue name and job ID, matching BullMQ's per-queue identity behavior. Execution cancellation now clears the worker lease and heartbeat in the same guarded status update, preventing a cancelled record from retaining a live-looking lease. Added a regression contract test and production-verifier checks.

Validation performed: production verifier passed; OpenAPI inventory passed (65 paths / 93 operations); safe retry runtime checks passed (4); AI pricing/cache passed (25/25); invoice CSV, exact-money (13 assertions), and bounded request-body (4 cases) checks passed; TypeScript/TSX syntax scan covered 267 files with zero syntax errors. Bun tests, ESLint, semantic typecheck, Next.js build, and PostgreSQL integration/concurrency tests remain unverified in this environment. No live Supabase connection or migration application was performed. Provider deliveries without a stable identifier still require an explicit sender idempotency contract for guaranteed deduplication.

## v37 — API-trigger request idempotency

The authenticated manual workflow execution route previously had no idempotency contract, so a client retry after a lost response could create a second durable execution. Added optional `Idempotency-Key` support through the real `startExecution()` path, request-digest binding, unique database index, conflict handling for key reuse with different payloads, and a 409 response. Added `0047_trigger_request_idempotency.sql`, Bun regression tests, and production verifier invariants. Verification available in this environment passed for the static verifier, OpenAPI inventory, and existing standalone runtime checks; Bun tests, full semantic typecheck, lint, production build, and PostgreSQL integration/concurrency tests remain unverified. No live migration was applied.

## v38 — block unsafe full-workflow retries

The retry route restarted failed workflows from the beginning even when prior nodes had already completed external side effects or an interrupted provider call had an unknown outcome. Added a fail-closed retry gate based on persisted node execution records: completed non-pure nodes, completed HTTP writes, and ambiguous provider outcomes return HTTP 409 (`RETRY_MAY_DUPLICATE_SIDE_EFFECT`) rather than silently replaying side effects. Pure control/transform nodes and read-only HTTP calls remain eligible. This is intentionally conservative; checkpoint-aware resume is still needed for safe retries after side effects. Static verification added; full Bun/PostgreSQL CI remains unverified and no live migration was applied.

## v39 — fenced skipped-node checkpoints and stable HTTP action identity

Fixed two execution-recovery correctness gaps: skipped nodes were marked resolved before persistence errors were checked, and their inserts were not atomically fenced by the active worker lease. Added a service-role-only `checkpoint_node_skipped` RPC that locks/validates the running execution lease and inserts the checkpoint transactionally. The runtime now fails closed if that checkpoint cannot be persisted and marks the node resolved only after success. Also changed generic HTTP write idempotency keys to derive from durable execution ID + workflow node ID + method instead of ephemeral node-execution IDs, preserving the key if the same node is re-entered within the same execution. Added Bun contract coverage, a disposable-PostgreSQL SQL test, and verifier assertions. Static and standalone checks passed; Bun, semantic typecheck, lint, production build, and PostgreSQL test execution remain unverified. No live migration was applied.

## v40 — Integration action identity and ambiguous provider outcomes

- Added deterministic provider/action identity helpers for generic HTTP writes, Slack, Gmail, and custom connector operations.
- Slack messages use stable `client_msg_id`; Gmail sends include stable RFC `Message-ID` for reconciliation only (not claimed as provider idempotency); custom connector writes send `Idempotency-Key` where available.
- Ambiguous write outcomes from Slack/Gmail/custom connectors now fail closed with `PROVIDER_OUTCOME_UNKNOWN`; retry API blocks a full-workflow replay after this outcome.
- Added regression assertions and `REMEDIATION-REPORT-V40.md`.
- Still not production-certified: no full dependency-aware CI or actual PostgreSQL concurrent/crash-recovery run completed here, and provider-aware one-click reconciliation remains a follow-up requirement.

## Remediation v41 — explicit provider-outcome reconciliation

Added a durable, append-only, organization-scoped operator reconciliation ledger for ambiguous external actions, with owner/admin-only inspection and recording endpoints. Final decisions are transactionally single-write per node; cross-tenant lookups, non-failed executions, and non-ambiguous nodes are rejected. Reconciliation intentionally does not auto-resume a workflow. `supabase/tests/0049_provider_action_reconciliation.sql` covers the key database contracts on disposable PostgreSQL. This remains unverified against a running PostgreSQL instance and is not a production-readiness certification.

## v42 — Canvas correctness and safety pass

- Fixed canvas edge deletion so React Flow changes are mirrored into the persisted workflow draft.
- Added canonical drag/drop payload resolution and rejected malformed, oversized, unknown, or hidden legacy node payloads.
- Added editor-level connection guards for trigger targets, self-links, duplicates, condition/router handles, and cycles.
- Fixed save race behavior so failed saves do not clear dirty state and edits made during an in-flight save remain marked dirty.
- Added regression tests and production invariant checks. Full runtime/build/PostgreSQL verification remains a release gate.


## v43 — Trigger editor contract correctness

Fixed the trigger property editor so manual triggers no longer show webhook path/method settings due to a truthiness/coercion bug. Removed the misleading webhook method selector because public ingress currently accepts POST only. Added inline validation matching the real webhook path schema and clarified that endpoint/secret provisioning is a separate operation; schedule configuration remains in the schedule service rather than pretending to be a canvas trigger node. Added regression assertions and production verifier invariants. Full Bun/TypeScript/lint/build/PostgreSQL/provider integration validation remains required; no live migration was applied.

## v44 — Schedule creation and workflow eligibility contract

Added a real schedule-creation form to the Automation Hub, scoped its workflow choices to the selected project and active/valid workflows, normalized the API's snake_case schedule payloads at the UI boundary, and aligned schedule create/re-enable APIs with worker eligibility rules. Added verifier invariants. Static verifier, OpenAPI inventory, TypeScript syntax scan (277 files), and existing standalone runtime checks passed. Bun suite, semantic typecheck, lint, production build, PostgreSQL concurrency tests, and live scheduler integration remain unverified; no live database migration was applied.

## v45 — Reject unknown node types before activation

The DAG validator now checks each node against the canonical node configuration catalog and rejects unknown types during workflow validation rather than allowing activation and failing later with `UNKNOWN_NODE_TYPE` in the executor. Registered hidden legacy nodes remain subject to explicit compatibility checks, including rejection of the unsupported legacy loop node. Added a Bun regression test and production-verifier assertions. Static verifier, OpenAPI inventory, safe retry checks, and AI pricing checks passed; Bun, semantic typecheck, lint, production build, PostgreSQL integration/concurrency, and provider integration tests remain unverified. No live migration was applied.

## v46 — Explicit node runtime-support contract

Added a canonical runtime-support classification for every catalogued node: direct executor, adapter-normalized, execution-engine orchestrated, or unsupported legacy. DAG validation now rejects both unknown types and registered types explicitly marked non-executable. Added regression coverage that cross-checks catalog entries against direct executors and special runtime handling, plus static verifier checks for complete catalog/contract parity. Static verifier, OpenAPI check, safe retry, AI pricing/cache, invoice CSV, exact-money, and bounded request-body checks passed. Bun tests, semantic typecheck, lint, production build, PostgreSQL integration/concurrency, and provider integration remain unverified; no live Supabase migration was applied.


## v47 — Draft-mode security validation
- Kept plaintext HTTP authentication headers as fatal DAG validation errors even when `allowIncompleteConfig` is enabled for AI drafts.
- Added regression coverage and production-verifier assertions.
- Full Bun/TypeScript/ESLint/build/database/provider integration verification remains outstanding.

## v48 — Native GitHub and Shopify webhook trigger expansion
- Expanded inbound webhook setup from generic HMAC and Stripe to native GitHub and Shopify signature protocols.
- Added timing-safe signature verification for GitHub `X-Hub-Signature-256` and Shopify `X-Shopify-Hmac-Sha256`, plus provider-native event filtering via `X-GitHub-Event` and `X-Shopify-Topic`.
- Added owner/admin scoped provider-secret updates that encrypt the new secret and never return it; generic LaylaFlow secret rotation remains separate.
- Added migration `0050_github_shopify_webhook_signatures.sql` to widen the database signature constraint, with regression coverage and verifier checks.
- Static production verifier, OpenAPI inventory, and standalone native-signature/event-type smoke tests passed. Bun, dependency-aware typecheck, lint, production build, PostgreSQL migration tests, and live provider tests remain unverified. Migration 0050 has not been applied to live Supabase.

## v49 — Shared node-definition and property-editor contract
- Added typed property-editor metadata to the canonical node definition and assigned it to all 26 catalogued node types.
- PropertyPanel now chooses its field component through the canonical `config.editor` metadata instead of a second node-type map, reducing palette/editor drift when expanding the node catalog.
- Added catalog contract regression coverage and production verifier assertions.
- Static verifier, OpenAPI inventory, five standalone runtime checks, and TypeScript parser scan (274 files) passed. Full Bun tests, semantic typecheck, ESLint, production build, PostgreSQL integration/concurrency, and live provider integration remain unverified.

## v50 — Nested field mapper expansion
- Added a shared nested-path mapper supporting object paths, array indexes, nested output construction, literal values, and legacy dotted top-level keys.
- Rejected prototype-polluting paths and conflicting/duplicate target paths; executor reports invalid mappings as non-retryable `MAPPING_INVALID` failures.
- Expanded the mapper property editor with structured mapping rows, optional input expression, preview-only sample payload, preview output, and advanced JSON editing.
- Added focused regression tests and verifier invariants. Strict standalone TypeScript compilation of the mapper utility, runtime assertions (8), touched-file parser checks, production verifier, OpenAPI check, and existing standalone smoke tests passed. Full Bun/CI/database/provider integration checks remain outstanding.

## v51 — Execution-backed mapper field discovery
- Connected the visual Field Mapper to completed executions of the currently selected workflow. Users can choose recorded execution data and select real fields from successful upstream nodes rather than manually guessing node IDs and source paths.
- Field discovery traverses only transitive predecessors in the workflow graph, excludes failed/disconnected/downstream nodes, supports nested objects and array indexes, and adds source paths rooted at the upstream node ID.
- Uses the existing organization-scoped execution logs API, which redacts sensitive output values. Discovery rejects unsafe/unrepresentable keys and bounds traversal depth and result count (500 fields).
- Added focused regression tests and production verifier invariants. Production verifier, OpenAPI check, strict standalone utility compilation, five runtime assertions, and TypeScript syntax checks passed. Full Bun suite, application typecheck, ESLint, production build, PostgreSQL integration/concurrency, and live provider tests remain unverified.

## v52 — Execution debugger timeline filtering
- Added node ID/type/error search and status filters to the execution detail timeline.
- Added an explicit no-match state and clear-filters action.
- Kept filtering scoped to node execution records already loaded for the selected execution.
- See `REMEDIATION-REPORT-V52.md`.

## v53 — Workflow test runner backed by real executions
- Added a canvas Test runner tab with JSON trigger payloads, node-output assertions, live status refresh, and persisted test history.
- Tests execute the saved workflow through the production execution engine; assertions are evaluated against persisted successful node outputs, not mock/simulated results. Test metadata is stored separately from the trigger payload.
- Added organization-scoped test-run API routes, bounded payload/assertion validation, rate limiting, six assertion operators, and migration `0051_workflow_test_runs.sql` with RLS enabled and direct client grants revoked.
- Added static production-verifier coverage and regenerated OpenAPI inventory (67 paths, 98 operations). Full Bun/typecheck/lint/build/database/concurrency/provider integration verification remains outstanding. Migration 0051 has not been applied to live Supabase.

## v55 — Canvas editing operations
- Added bounded undo/redo history, keyboard shortcuts, drag multi-select, ID-safe copy/paste, and deterministic DAG auto-layout to the existing canvas editor.
- Added focused regression tests and production verifier invariants. No schema changes or live database operations.
