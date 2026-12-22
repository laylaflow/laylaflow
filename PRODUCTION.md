# LaylaFlow Production Deployment

> Status 2026-12-05: this deployment model is running against the live `laylaflow` Supabase project, which has every migration through 0231 applied.

## Required runtime

- Bun 1.3.4
- Redis for BullMQ (`REDIS_URL`)
- Supabase project with the migrations in `supabase/migrations/`
- `NEXT_PUBLIC_SUPABASE_URL`
- `NEXT_PUBLIC_SUPABASE_ANON_KEY`
- `SUPABASE_SERVICE_ROLE_KEY`
- `CREDENTIAL_ENCRYPTION_KEY` (32-byte hex)
- `NEXT_PUBLIC_APP_URL`
- `OPENAI_API_KEY` when the knowledge-base/RAG feature is enabled

## Deployment model

The production deployment consists of a Next.js standalone server and a BullMQ execution worker. The worker is required for workflow execution; production startup fails if Redis is missing. Prefer separate web and worker processes/replicas so execution lifecycle remains isolated from web deploys. The bundled `.zscripts/start.sh` is supported for single-process platforms and starts one worker alongside the web server.

For multi-container deployments, run the same worker bundle as one or more dedicated worker replicas instead of using the bundled start script. BullMQ provides durable job delivery and worker concurrency through Redis.

## Database

Supabase/Postgres is the sole production database. SQLite/Prisma preview artifacts are not packaged or used by the application.

Apply every migration in filename order before serving traffic. The deployment must not start with a database behind the application migration version.

Apply the migrations before serving traffic:

```bash
supabase db push
```

Database deployment is owned by the Supabase migration pipeline; do not reintroduce a local SQLite/Prisma push step.

## Verification gate

```bash
bun install --frozen-lockfile
bun run lint
bun run typecheck
bun test
bun run build
```

A deployment is considered failed if any command exits non-zero.

## Migration order

Apply every migration in `supabase/migrations/` in filename order. The production schema and hardening are composed of every migration in `supabase/migrations/` (currently 0001 through 0253 for the numbered files; 267 files in total, 36 of them timestamp-named since the 2026-12 renames); apply all of them in order. Migration 0140 adds marketplace trust tiers, frozen security/side-effect evidence, listing lineage and install provenance. Migration 0141 makes marketplace approval atomic: it locks the source connector, validates the reviewed snapshot, supersedes the prior listing and updates the connector pointer in one transaction. docs/LAUNCH_CHECKLIST.md lists what to do before going live. Migrations 0008-0036 add refresh locks, actor-bound/server-only RPC permissions, atomic workflow/member state transitions, encrypted webhook-secret support, invitation-aware auth bootstrap, integrity indexes, execution checkpoints/leases, webhook idempotency/recovery, the application-table data-plane lockdown, server-side dashboard execution aggregation, webhook delivery reconciliation, platform expansion, advanced workflow capabilities, conversation delivery, idempotent execution retries, fenced/idempotent scheduled occurrences, transactional human-approval lifecycle handling, provider-aware webhook signatures/event filters, metadata-only durable AI agent run/tool audit records, immutable proposal-only agent action approvals, one-time approved action execution, and metadata-only durable execution event history. Migration 0144 marks workflows paused by a plan downgrade so an upgrade can restore them (a downgrade never deletes). Migration 0148 adds database wrappers that apply the plan's member cap atomically when inviting or activating a member, so two invitations sent at once cannot exceed it. Migration 0149 fixes agent orchestration lease reconciliation. Migration 0129 adds project-scoped Shopify Admin GraphQL webhook subscription IDs and credential links for managed subscription lifecycle. Migration 0130 adds project-scoped GitHub repository hook IDs and credential links. Migration 0131 adds project-scoped Telegram bot credential links; migration 0132 resolves the stable Telegram bot ID and enforces one managed endpoint even when the same bot token is saved in multiple credentials. Migrations 0184-0186 rebuild the Virtual Office as the architectural blueprint floor (departments, rooms, pre-built desks, live floor updates, and the typed node engine); migration 0191 retires the legacy Office schema those replace. Migration 0192 stores each run's trigger payload and step outputs so real app actions and approval resumes keep their working data. Migration 0193 adds the Office schedule trigger with claim-based firing. Migration 0194 records intake events so one webhook event starts exactly one run. Migration 0195 adds the app_requests picker-feedback table. Migration 0196 makes Office runs durable: saved as queued, claimed and heartbeated by the worker, and recovered after a restart. Migration 0197 restricts the knowledge-base search RPCs to the service role. Migration 0198 lets an approval rejection resume along a rejected edge, capped by maxIterations inside the decision transaction. Migration 0199 stores the note a desk hands to the next desk. Migration 0200 gives each office its own private intake webhook path. Migration 0201 restores the different-reviewer rule on approval decisions (the person who started a run cannot approve it unless no other active owner or admin exists), which the rejection-loop migration 0198 had dropped. Migration 0210 makes event-delivery settlement worker-fenced: only the worker that claimed a delivery can settle it. Migration 0211 adds data stores v2 (typed columns, unique columns, row expiry, atomic writes). Migration 0213 adds organization variables. Migration 0214 adds agent_runs.parent_run_id. Migration 0215 adds conversation sessions for the conversation trigger (one chat per organization, channel and customer, active for 24 hours after the last message). Migration 0216 adds per-agent monthly spending limits with a cheaper fallback model for the Virtual Office. Migrations 0217 and 0218 record which connected apps an AI Employee may use as tools and who granted them. Migration 0219 lets an organization lock apps to company-owned connections. Migration 0220 stores duplicate-decision proposals for AI steps. Migration 0221 adds reminders and escalation for Virtual Office approvals. Migration 0228 gives organization variables a type and a per-environment value (test, production, or all environments as the fallback); apply it before deploying code that reads variables. Migration 0229 starts parallel branch waves atomically: provider steps (HTTP, messaging, spreadsheets, connector actions, sandboxed code) may run concurrently inside one bounded, lease-fenced wave whose members commit honestly per step in canonical node-ID order. Migration 0231 lets a debug run pause at a breakpoint: the manual Run from the app parks transactionally before the marked step starts (lease released, the run snapshot loses that breakpoint), and the execution detail releases it, so the step runs fresh exactly once; production runs never pause. Migration 0235 (applied by name as `revoke_excess_table_privileges`) removes TRUNCATE, TRIGGER and REFERENCES from anon and authenticated on five tables and limits anon to published marketplace reads. Migration 0239 makes the agent action claim refuse execution when the approver is no longer an active owner or admin. Migration 0240 adds a unique content-hash index so one project cannot hold the same knowledge document twice. Migration 0241 adds AI usage, step health, per-integration error and credential health numbers to the operational metrics. Migration 0248 restores the workflow circuit breaker (columns and function) that production already had under the name 0239_workflow_circuit_breaker; it is safe to run twice. Migration 0242 adds `knowledge_ingestion_log`, a service-role only history of knowledge base uploads (processing, ready, failed) that the upload page reads through `/api/v1/knowledge-base/ingestions`. Migration 0253 adds saved LayPilot assistant conversations (`laypilot_conversations`, `laypilot_messages`): service-role only, one person in one organization, erased when the member is removed (trigger) or the user or organization is deleted. Migration `20261221090000_office_desk_inbox` (applied by name as `office_desk_inbox`) adds `office_desk_messages`, the Virtual Office desk inbox: an owner or admin leaves a short note for a desk and the AI Employee seated there reads its unread notes at the start of its next step (marked read once the step succeeds); service-role only; apply it before deploying code that reads the inbox; to undo it, follow the rollback note at the top of the file. Migration `20261221100000_office_desk_inbox_from_desk` (applied as `office_desk_inbox_from_desk`) adds the `from_desk_code` column so a desk can leave a note for a connected desk; apply it right after the first one and before deploying the code. Migration `20261222090000_laypilot_brief_email` (apply by name as `laypilot_brief_email`) adds `laypilot_brief_email`, the opt-in switch and last-sent time for LayPilot's daily brief email, with two service-role functions that claim and release who is due; service-role only; apply it before deploying code that runs the worker sweep (the sweep logs a failed claim and does nothing else until it exists); to undo it, follow the rollback note at the top of the file.

## AI workflow drafts and knowledge-base queries

Set `OPENAI_API_KEY` to enable server-side AI workflow draft generation and the default OpenAI provider. Migration `20261209055707_office_agent_feedback` (applied by name as `office_agent_feedback`) records how Virtual Office AI Employees' work was received (reviewer approve, edit and reject, thumbs up and down) in a service-role only table and adds pause columns to `office_agent_limits`; a paused agent's desk steps stop until an owner resumes it; to undo it, follow the rollback note at the top of the file. Migration 0247 adds large PDF uploads (up to 100 MB and 1,000 pages, read in the background): a private `knowledge-uploads` storage bucket, progress and lease columns on `knowledge_ingestion_log`, the `knowledge_ingestion_pages` table and the `claim_knowledge_upload` function; the worker service reads them, so it needs at least 1 GB of memory; to undo it, follow the rollback note at the top of the file. Migration 0243 adds keyword search to the knowledge base (a full-text index and a guarded search function) so answers combine meaning-based and exact-word matching; to undo it, follow the rollback note at the top of the file. Migration 0205 fixes cancel_execution_tree, whose node update was ambiguous against its own result column. Migration 0209 repairs the event-subscription URL check, whose pattern was over PostgreSQL's regex repeat limit so every insert failed. `LAYLAFLOW_WORKFLOW_GENERATION_MODEL` optionally selects the draft-generation model. The previous LAYLAFLOW_WORKFLOW_GENERATION_MODEL name remains supported during the transition. Users may instead select a project-scoped OpenAI API-key credential for RAG and AI workflow nodes where supported. The workflow-draft endpoint validates the generated schema and DAG, adds a manual start node when needed, and inserts human-approval gates before email, Slack, custom-connector, and HTTP actions. Drafts are returned to the editor but are not saved or executed automatically. Configure `ANTHROPIC_API_KEY` only if using Anthropic-backed AI nodes with server-managed credentials.

## Security model

API authorization uses the live `organization_members` row tied to the user's `profiles.org_id`. JWT `app_metadata` is not trusted for authorization decisions. Supabase RLS remains enabled as defense in depth. Direct PostgREST table privileges for anon/authenticated clients are revoked for application tables; application routes perform explicit tenant/resource and role checks before service-role operations. The RLS membership predicate is `private.is_org_member(text)`, not exposed through PostgREST, and its SECURITY DEFINER execution is limited to authenticated and service_role.

## Shopify-managed webhook subscriptions

Shopify subscriptions are registered per shop through the Admin GraphQL `webhookSubscriptionCreate` mutation and removed through `webhookSubscriptionDelete`. The selected project credential must contain the shop's Admin API access token and `shop` domain, and the app must be granted the access scope required by each selected topic in its app configuration or Dev Dashboard. The Shopify app client secret is stored separately in the encrypted webhook-secret field and is used for `X-Shopify-Hmac-Sha256` verification. Shopify topic filters use delivery names such as `orders/create`; each selected topic is registered individually (up to 20 per endpoint) and persisted with its remote subscription ID. The Webhook Triggers workspace can check remote subscription state and restore subscriptions Shopify removed after repeated delivery failures. Shopify retries failed HTTPS deliveries eight times over four hours and can automatically delete an Admin-API-created subscription after eight consecutive failures; fix the underlying endpoint errors before restoring, or Shopify may remove them again. Migration 0129 must be applied before deploying this code.

## GitHub-managed repository webhooks

GitHub repository hooks are registered through `POST /repos/{owner}/{repo}/hooks`, with an HTTPS destination, explicit event list, JSON delivery format, and encrypted HMAC secret. The selected project credential must be a fine-grained token or GitHub App installation token with Webhooks repository permission (write), or a classic token with `admin:repo_hook` or `repo` scope. LaylaFlow stores the repository owner/name, remote hook ID, and credential reference; deletion removes the remote hook first. Secret rotation updates GitHub and LaylaFlow with compensating rollback if local persistence fails. The Webhook Triggers workspace can check and restore missing or drifted hooks. Migration 0130 must be applied before deploying this code.

## Telegram-managed bot webhooks

Telegram bot webhooks are configured through the Bot API `setWebhook`, checked with `getWebhookInfo`, and removed with `deleteWebhook`. The project-scoped Telegram API-key credential contains the bot token. LaylaFlow generates a random `secret_token`, stores it encrypted, and verifies the `X-Telegram-Bot-Api-Secret-Token` header in constant time. Explicit update types are passed as `allowed_updates`; both registration and deletion preserve pending updates (`drop_pending_updates: false`). Telegram allows one webhook URL per bot, so migrations 0131 and 0132 enforce one managed endpoint per stable Telegram bot identity, including when a bot token is duplicated across credential records. The workspace checks and restores remote state. Telegram's numeric `update_id` is used for delivery idempotency. Migrations 0131 and 0132 must be applied before deploying this code.

## Webhook delivery replay protection

Delivery idempotency keys are derived from authenticated material only. Stripe uses the event ID in its signed payload; Telegram uses the authenticated update's numeric `update_id`; LaylaFlow HMAC uses signed event IDs when present or the verified signature; GitHub and Shopify use a signed payload event ID when present or the verified body HMAC. Their transport delivery-ID headers are deliberately not trusted as idempotency keys because those headers are not included in the provider's body signature. The GitHub `X-GitHub-Event` and Shopify `X-Shopify-Topic` headers are likewise not covered by the body HMAC, so LaylaFlow never uses them as local event-filter authorization. Selected events/topics are enforced when the managed provider subscriptions are created; reconciliation checks provider-side drift. Stripe event type and Telegram update type are carried in the authenticated payload and remain eligible for local filtering. For GitHub/Shopify payloads without a signed event ID, an identical signed body is treated as the same delivery. This prevents changing an unsigned header from bypassing replay protection, with the corresponding tradeoff that two distinct provider events with byte-identical payloads cannot be distinguished without a signed delivery identifier. Generic LaylaFlow senders should include a unique `event_id` (or `id`) inside the signed JSON body: an unsigned `Idempotency-Key` header is ignored, and a timestamped signature changes when its timestamp changes, so a sender that re-signs the same body with a new timestamp cannot be deduplicated reliably without a stable signed body ID.

## Execution integrity

Each execution persists the exact workflow definition and version used for that run. Later workflow edits do not mutate already queued executions. Workflow revisions and version history are committed atomically through `save_workflow_revision`. Workers periodically reconcile durable `pending` executions so a crash between database insertion and queue publication cannot strand an execution permanently.

## Auditability

Authenticated successful mutating API calls are recorded in `audit_logs` with organization, user, route, resource id, IP address, user agent, and timestamp. Audit write failures are logged operationally without failing the business mutation.


## AI-assisted workflow explanation and execution diagnosis

- `POST /api/v1/ai/workflows/explain` explains a saved workflow using its organization-scoped definition and reports structural/configuration warnings. It does not modify the workflow.
- `POST /api/v1/ai/executions/debug` diagnoses an organization-scoped execution using redacted workflow and node-execution evidence. Suggestions are advisory; the endpoint never edits or retries an execution.

- Both endpoints require `OPENAI_API_KEY`, use the configured workflow generation model, apply per-user rate limits, bound request/context sizes, and fail closed when the AI provider is unavailable.

### Migration 0117 — durable AI execution incidents and guarded repairs

Apply `supabase/migrations/0117_execution_ai_incidents.sql` before deploying this version. Each AI diagnosis is persisted against its organization, execution, workflow and redacted evidence digest. Incident evidence and bounded repair diffs are immutable; full workflow definitions (which may contain credentials) are never duplicated into incident storage. Status transitions and actor metadata are recorded in a separate append-only event table. Browser roles have no direct table or RPC privileges.

The executable AI repair surface is deliberately bounded to at most five node-setting changes: reduce `maxRetries` or increase `timeout` only on a failed `http_request` node whose method is GET, HEAD, or OPTIONS (timeout is capped at 300,000 ms; an unset timeout already inherits the runtime's 300,000 ms default and is not increased). It never increases retries or changes credentials, URLs, request payloads, permissions, node types, or graph topology. A proposal captures its exact workflow version and base-definition hash. Owners/admins review the diff; the creator cannot self-approve when another active owner/admin exists. Applying an approved proposal replays only the immutable diff against a row-locked workflow, checks every before-value, validates the resulting graph, and creates a new workflow version transactionally. If the workflow has changed since diagnosis or a before-value no longer matches, the proposal is marked stale and cannot overwrite the newer revision. Existing executions retain their saved workflow snapshots. AI suggestions that do not produce a valid bounded diff remain advisory only.

### Migration 0118 — post-repair outcome verification

Apply `supabase/migrations/0118_execution_ai_incident_outcomes.sql` after migration 0117 and before deploying this version. Applying a repair moves the incident to `awaiting_verification`. The first post-apply execution on that exact workflow version to reach a terminal state is linked transactionally to the incident and records `succeeded`, `failed`, `timed_out`, or `cancelled`. The database trigger locks the pending incident, fences on the applied workflow version and timestamp, and appends an `outcome_recorded` audit event. A repair is not reported as successful merely because its configuration was applied; a subsequent execution must complete successfully.

Full replay is also a guarded, idempotent operation. The execution must be terminal, the preflight rejects unresolved provider outcomes, and the caller must explicitly confirm that replaying external side effects is safe. The execution-detail workspace supplies a fresh `Idempotency-Key` per deliberate replay; retries of that same request converge on the original replay execution. Resume and replay-from-step retain their checkpoint and unknown-outcome safeguards. The authenticated browser E2E opens the real AI Operations workspace and loads its tenant-scoped incident feed.

The incident inbox is available from the execution detail workspace. The list endpoint omits the proposed full workflow definition and exposes only the redacted diagnosis, bounded diff, review state and metadata-only event history. Apply is a separate explicit action after approval. The database RPC is idempotent for repeated apply requests and fences application on both version and definition hash. Pending and approved proposals expire after seven days; loading the incident feed reconciles expired records and appends expiry events.

### Migration 0030 — idempotent execution retries

Apply `supabase/migrations/0030_idempotent_execution_retries.sql` before deploying this version. It adds retry-request deduplication and preserves the original execution link; retries require the saved execution workflow snapshot.


### Migration 0031 — idempotent schedule claims

Apply `supabase/migrations/0031_idempotent_schedule_claims.sql` before deploying this version. It leases due schedules with a fencing token and stable occurrence timestamp, and uniquely keys each scheduled execution so a crash after enqueue cannot execute the same cron occurrence twice.

### Worker authorization and queue recovery

Workers treat the persisted execution row as authoritative: queued workflow/project identifiers must match the execution record, and credential resolution uses the persisted project scope. Transient execution-claim RPC errors leave durable state intact for retry/recovery. Scheduled executions remain `pending` if Redis publication fails after the database insert, allowing the pending-execution recovery loop to publish the same idempotent job later. The worker's pre-claim error handling only marks still-pending rows failed; updates to running executions require the current worker lease. Heartbeat RPC results are checked for both resolved errors and a `false` lease result. If ownership cannot be confirmed, the worker aborts the execution and only marks it failed when its lease still matches. An operation returning after an abort is recorded as `EXECUTION_OUTCOME_UNKNOWN`; operators must verify the external provider before retrying. Full live failure-injection testing is still required before production certification.

### Migration 0032 — transactional human approvals

Apply `supabase/migrations/0032_transactional_human_approvals.sql` before deploying this version. Approval pause creation now atomically persists the waiting node, approval request, and execution waiting state. Approval decisions are transactional and organization-scoped; an approval rejection cancels the execution so downstream nodes cannot run. Overdue approvals are expired by the worker reconciliation loop. If Redis publication fails after an approval is accepted, the durable pending execution remains eligible for recovery; recovery can republish an execution whose previous BullMQ job is completed.

The approval inbox is visible to organization owners/admins, matching the server-side role checks. The API records decision notes and reviewer identity. Apply the migration before deploying the application code; a code-only rollout against an older schema will fail closed. Live PostgreSQL/RLS/Redis concurrency tests are still required before production certification.


### Migration 0033 — provider-aware webhook triggers

Apply `supabase/migrations/0033_provider_webhook_triggers.sql` before deploying this version. Existing generic HMAC endpoints remain compatible. Stripe endpoints can now verify Stripe's timestamped `stripe-signature` header, reject stale signatures, filter configured event types, and use Stripe event IDs for durable delivery deduplication. Configure the Stripe endpoint signing secret in LaylaFlow and set Stripe's destination URL to the generated webhook endpoint. Provider-supplied secrets are encrypted at rest and never echoed by the create API.

## AI agent playground and tool safety

The AI Agent Playground uses bring-your-own provider keys for OpenAI/Anthropic, or a server-configured local model. Provider keys entered in the playground are used for the request and are not saved as credentials. To enable integration tools, select valid project credentials. The broker exposes reviewed read operations for Airtable, Stripe, Google Sheets, Gmail, Notion, and GitHub. For Google Sheets append-row, Notion create-page, and GitHub create-issue, the agent can create an immutable proposal only; no provider call is made. Proposals are tenant/project/credential scoped, hashed in PostgreSQL, and reviewed by organization owners/admins. Approval records authorization only and does not execute the action; direct writes remain disabled until an idempotent executor with recovery semantics is implemented.


### Migration 0034 — durable AI agent audit history

Apply `supabase/migrations/0034_durable_agent_run_audit.sql` before deploying this version. Agent runs and individual tool attempts now persist status, model/provider, token counts, tool names, operation identifiers, timings and coarse error codes. The schema intentionally does not store prompts, model reasoning, provider API keys, tool arguments, or tool result payloads. Tool audit rows are created before provider operations; if the audit store cannot accept the row, the tool operation is blocked. The history API scopes reads to the active organization and limits member visibility to their own runs; owners/admins can inspect organization history. Direct browser-role table access is revoked.


### Migration 0035 — immutable agent action proposals

Migration `0035_agent_action_proposals.sql` adds private, tenant-scoped proposals for a small allowlist of agent write operations. The operation arguments and digest are immutable; proposal listing never returns the private payload. Owner/admin approval or rejection is an atomic status transition bound to the expected digest.

### Migration 0036 — one-time approved agent action execution

Migration `0036_agent_action_execution_once.sql` adds an explicit owner/admin execution endpoint for approved Google Sheets append-row, Notion create-page, and GitHub create-issue proposals. The database atomically claims an approved, unexpired proposal after rechecking its digest, project tenant, and credential validity. The server revalidates the provider operation and argument schema before calling the connector. A claim can be consumed only once.

This is **at-most-once invocation**, not a guarantee of provider-side idempotency: if a process crashes or a transport/provider response is ambiguous, the execution is marked `unknown` and is never retried automatically. Stale `running` claims are reconciled to `unknown` after two minutes when the proposal inbox is loaded. Owners/admins must reconcile ambiguous outcomes with the provider before taking further action. Live migration, provider, and concurrency testing remains required before production rollout.


### Migration 0037 — durable agent action execution ledger

Migration `0037_agent_action_execution_ledger.sql` adds an append-only metadata ledger for execution claims, success/failure, ambiguous outcomes, and interrupted executions. Claim/finalize/reconcile database functions append ledger events in the same transaction as their state changes. The owner/admin proposal inbox can display a bounded event timeline. The ledger stores only status codes, digests, durations, actor IDs, and timestamps; it does not store action arguments or provider response bodies. RLS is enabled and direct `anon`/`authenticated` access is revoked. This migration has not been applied to any live database in this implementation workflow.

## Webhook replay protection

Generic webhooks accept two signature forms. The recommended form sends the Unix time in seconds in `x-webhook-timestamp` and signs `{timestamp}.{raw body}` with HMAC-SHA256 (hex digest in `x-webhook-signature`); requests more than 5 minutes from server time are rejected, and duplicate deliveries are detected from the signature itself rather than from unsigned headers. The legacy form signs the body only and never expires. After all senders have migrated, set `WEBHOOK_REQUIRE_TIMESTAMP=true` to reject the legacy form. Stripe, GitHub and Shopify webhooks use their own provider schemes and are unaffected.

## Platform provider keys in workflow nodes

Slack, OpenAI, AI Agent and Knowledge-base nodes use only the credential attached to the node. They do not fall back to the platform's `SLACK_BOT_TOKEN`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY` or `GEMINI_API_KEY`, so one tenant cannot post to the operator's Slack workspace or spend the operator's AI quota. For a single-company self-hosted install, set `ALLOW_PLATFORM_ENV_CREDENTIALS=true` to restore the fallback. Platform features that intentionally use the server key (AI workflow generation, explanations, knowledge-base ingestion) are separate and are governed by the per-organization AI budget.

## Outbound request safety (SSRF and DNS rebinding)

User-controlled URLs (HTTP node, custom connector node, custom connector execute route) are sent through `safeFetch` (`src/lib/safe-fetch.ts`). It resolves the hostname once, rejects the request if any answer is private, loopback, link-local or otherwise internal, and connects to that exact IP with the original `Host` header and TLS server name. The destination therefore cannot change between the check and the request. Redirects are never followed automatically. Egress firewall rules that block private ranges remain a good second layer.

## Client IP trust

Per-IP rate limits (login, public webhooks) and audit log IP addresses come from `src/lib/client-ip.ts`. `X-Forwarded-For` is read from the right, counting `TRUSTED_PROXY_HOPS` proxies (default 1, matching the bundled Caddy, which overwrites the header). Behind an extra proxy or CDN, set the real number of hops. Set 0 only when the app has no proxy in front; forwarding headers are then ignored.

## Metrics scraping, Redis auth, and CSP nonces

Three hardening defaults to configure at deploy time:

- **Metrics**: `/api/v1/metrics` requires `METRICS_SCRAPE_TOKEN` in production — configure Prometheus with `Authorization: Bearer <METRICS_SCRAPE_TOKEN>`. With the token unset the endpoint answers 503 rather than exposing process internals to anonymous scrapers. (Development stays open for local stacks.)
- **Redis auth**: the compose Redis service requires `REDIS_PASSWORD` and compose builds `REDIS_URL` from it (`redis://:<password>@redis:6379` — URL-safe characters only). A platform-managed Redis should equally require auth; put the password in the URL.
- **CSP**: script-src is nonce-based (per-request nonce from `proxy.ts`; every page renders dynamically, so do not add static prerendering or ISR without revisiting `src/proxy.ts` and the root layout). Inline scripts added by third-party code must be given the request nonce via `headers()` — see the Next.js CSP guide.

## Google Gemini in AI Agent nodes

The AI Agent node can use Google Gemini (text generation only) through a project credential for the `gemini` integration (API-key auth). The key is sent in the `x-goog-api-key` header to the fixed `generativelanguage.googleapis.com` host. Gemini runs through the same per-organization AI budget reservation as the other providers, and thinking tokens are counted as output tokens.

Supported, priced models: `gemini-3.5-flash-lite`, `gemini-3.1-flash-lite`, `gemini-3.1-pro-preview` (with the over-200k prompt tier). Gemini models whose published price changes on a scheduled date are deliberately unpriced in the catalog until reviewed (usage is still budgeted, cost shows as unpriced). Gemini is not yet available in the agent playground or for tool calling, and RAG still uses OpenAI embeddings. Review `src/services/ai-pricing.ts` against https://ai.google.dev/gemini-api/docs/pricing before relying on cost figures.


### Migration 0124 — atomic revocation of approved agent action proposals

Apply `supabase/migrations/0124_agent_action_proposal_revocation.sql` after migrations 0035–0037, 0085, 0086, 0090 and the intervening migrations. Owners/admins can revoke an approved proposal only while its execution remains `not_started`. Revocation and the one-time execution claim lock the same proposal row, so only one can win: a committed revocation prevents the provider call; a committed claim makes revocation fail closed. The append-only metadata ledger records the revoking actor and payload digest without storing action arguments or provider responses. The Agent Playground exposes the action and a revoked-history view. The API is at `POST /api/v1/ai/agent/proposals/{id}/revoke`.


### Webhook delivery identity ledger

Migration `0138_webhook_delivery_identity_ledger.sql` adds a SHA-256 fingerprint of the authenticated idempotency identity to each reserved delivery. The raw idempotency key remains server-side in the existing ledger; the API exposes only the fingerprint. GitHub `X-GitHub-Delivery` and Shopify `X-Shopify-Webhook-Id` may be retained as informational provider metadata, explicitly marked untrusted, and are never used for deduplication. Delivery history scopes both original executions and retry executions to the webhook's project. Retries remain execution records linked to the original execution through `replay_of`; they do not create a second provider delivery row.


### Webhook retry lineage

Delivery history walks the project-scoped `executions.replay_of` graph from each original webhook execution, so retries of retries remain attached to the same original provider delivery in the workspace. Traversal is cycle-protected and bounded to 20 levels / 500 descendants per response, with parent IDs queried in batches of 50; truncated history is explicitly indicated. Retry creation remains idempotent on `(replay_of, retry_request_key)`, with the database unique index resolving concurrent duplicate submissions to the first durable retry execution.


## Webhook delivery lifecycle reconciliation

Original provider-triggered executions now persist their source webhook endpoint ID (migration 0139), allowing the Webhook Triggers workspace to inspect both directions of the delivery ledger: reservations without durable executions and original webhook executions without matching delivery rows. Delivery status is classified from the execution state as accepted/queued, running, completed, failed, or ambiguous. Status buckets explicitly describe the most recent 50 ledger records and are paired with the exact total ledger count; reverse-integrity findings are counted separately rather than inflating the sampled ambiguous bucket. Stale unattached reservations, stale queued executions, missing execution rows, and ledger/status disagreements are surfaced with age and severity.

The owner/admin reconciliation action is deliberately narrow and endpoint/project-scoped. It advances only attached `pending` reservations whose execution still exists in the same project. It does not synthesize missing delivery identities, release reservations with uncertain ownership, or republish stale queued executions: a queue publish may already have happened and the workflow may have started side effects. Every explicit repair emits `webhook_delivery.reconciled`. The pre-existing background reservation reconciler remains unchanged.

The reverse scan is bounded to the newest 100 source-tagged original executions, while the delivery history remains bounded to 50 rows. Executions created before migration 0139 have no source endpoint ID and therefore cannot participate in the reverse missing-ledger check.


### Migration 0150 — webhook reconciliation least privilege

Migration `0150_webhook_reconciliation_invoker_security.sql` changes the endpoint-scoped webhook delivery reconciliation RPC from `SECURITY DEFINER` to `SECURITY INVOKER`. The function remains executable only by `service_role`, which already has the required table privileges and RLS bypass. Its search path is pinned to `pg_catalog, public, pg_temp`. This removes unnecessary owner-privilege elevation without changing the repair predicate or the workspace API. The SQL regression test verifies invoker mode, the pinned path, browser-role denial, and the service-role table grants.


### Migration 0151 — organization membership RLS helper hardening

Migration `0151_is_org_member_search_path_hardening.sql` hardened the membership predicate against temporary-table shadowing. Migration `20261209061624_move_org_membership_helper_private.sql` moves it to `private.is_org_member(text)`, rewrites all dependent RLS policies, and drops the public RPC. The helper remains `SECURITY DEFINER` with a pinned `search_path` and an explicitly qualified `public.organization_members` lookup. Only `authenticated` and `service_role` can execute it; the `private` schema is not part of PostgREST's exposed schemas. The SQL regression test verifies the helper cannot be invoked from the public schema or tricked by a caller-controlled temporary table.


### Twilio inbound webhook compatibility

Twilio form callbacks are verified using the exact externally visible URL (including its query string) plus all URL-encoded form parameters in case-sensitive key order, using the Twilio HMAC-SHA1 request-signature contract. Repeated form values are deduplicated and sorted before signing, matching the official Node SDK; they are not comma-joined. The public ingress reconstructs the URL from the forwarded scheme and original Host while preserving the encoded path and query. JSON callbacks are accepted only when the URL contains a matching `bodySHA256` digest. Unsupported Twilio content types are rejected.

After signature verification, form fields are normalized into the trigger object. Native message and status callbacks receive canonical event types (`message.received`, `message.<status>`, `call.<status>`, `recording.<status>`), and delivery identity uses the Twilio resource SID plus status so retries collapse while distinct status transitions remain separate. The Webhook Triggers test-event action now emits a native form-encoded Twilio sample through the same production ingress path.


### Mailchimp Marketing audience webhook compatibility

Mailchimp Marketing audience callbacks use a timestamped raw-body signature: `X-Mailchimp-Signature: t=<unix-seconds>,v1=<hex-hmac>`, where the HMAC-SHA256 message is `<timestamp>.<raw-request-body>`. The timestamp is limited to the five-minute replay window, and verification occurs before parsing or decoding the body. URL-encoded callbacks are decoded into nested objects (for example, `data[id]` becomes `data.id`); JSON callbacks remain supported. Retry identity uses the authenticated event type, `fired_at`, and contact identity when available.

Mailchimp's callback URL verification GET is now handled separately from POST delivery: it returns a plain-text 200 only for an active Mailchimp endpoint and never starts a workflow. The test-event action now sends native form-encoded Mailchimp events through production ingress. See the [Mailchimp Marketing webhook guide](https://mailchimp.com/developer/marketing/api-concepts/webhooks).


### Klaviyo system webhook compatibility

Klaviyo system webhook deliveries are JSON batches. Each batch event carries an `external_id`, a `topic`, and a nested event payload; `meta.klaviyo_webhook_id` must match the `Klaviyo-Webhook-Id` header. Signatures are verified as HMAC-SHA256 over the untouched raw body followed by the exact `Klaviyo-Timestamp` header value, using a timing-safe hexadecimal comparison and a five-minute timestamp window. The configured topic allowlist is applied per item in a mixed-topic batch, and batch identity is derived from the sorted event IDs/topics so provider retries do not create duplicate workflow executions. The test-event action emits the same native batch/header shape.


### Intercom notification webhook compatibility

Intercom notification webhooks use `X-Hub-Signature: sha1=<hex>`, an HMAC-SHA1 signature over the exact raw JSON body using the app's client secret. Event filtering uses the signed payload's `topic` field, not a guessed generic `type` value. Notification IDs in the signed body are retained as stable delivery identities so Intercom retries converge on the original workflow execution. The test-event action now emits the native `notification_event` structure and signature header.


### Typeform webhook signature and payload compatibility

Typeform's Typeform-Signature header is HMAC-SHA256 over the untouched request body, Base64-encoded and prefixed with sha256=. Ingress now requires that exact prefix and encoding and compares the complete value in constant time. Test events emit the native event_type: form_response envelope and the prefixed signature; the signed event_id is the delivery-ledger idempotency key.

### Calendly invitee webhook retry identity

Calendly's native payload uses the signed event field for its event name and payload.uri for the stable invitee resource identity. The raw request body is signed together with the Unix-seconds timestamp in Calendly-Webhook-Signature. For retries, the timestamp may change, so the timestamped signature is not a stable idempotency key. Ingress now uses event plus payload.uri as the delivery identity, while retaining the verified signature only as a fallback when the provider payload has no stable URI.

### Razorpay native webhook event normalization

Razorpay's native envelope uses entity: "event" and the signed event property (for example, payment.captured) as the event name; type is not the event discriminator. Event allowlists now resolve that signed field, and the test-event generator emits the native envelope. Razorpay documents x-razorpay-event-id as a unique event identifier, but it is not covered by the body HMAC; ingress therefore keeps the verified raw-body signature as the retry identity so an altered unsigned header cannot bypass deduplication.

### BigCommerce HTTPS webhook compatibility

BigCommerce HTTPS callbacks use the Standard Webhooks contract: `webhook-id`, `webhook-timestamp`, and `webhook-signature`. Verification computes HMAC-SHA256 over `<webhook-id>.<webhook-timestamp>.<raw-body>`, compares the versioned `v1` Base64 signature in constant time, and enforces the five-minute timestamp tolerance. The configured BigCommerce app client secret is the HMAC key (the Standard Webhooks SDK's base64 serialization is decoded back to the same key bytes). The signed message ID is the retry idempotency key; the legacy body-only `X-BC-Webhook-Signature` hex contract is not accepted. The workspace test-event action emits native Standard Webhooks headers and the native callback envelope (`producer`, `scope`, `store_id`, `created_at`, `hash`, and `data`).

### Webflow Data API webhook compatibility

Webflow API-created webhooks sign requests with `X-Webflow-Signature` using HMAC-SHA256 over `<x-webflow-timestamp>:<raw-body>`. The timestamp is Unix milliseconds and is limited to a five-minute window. Event filtering uses the signed `triggerType` field; form submission idempotency uses the nested `payload.id` where available. The test-event action now emits the timestamp and signature headers. Dashboard-created legacy webhooks that omit signature headers are intentionally not accepted by this signed-provider mode; use API-created webhooks with a stored signing secret.

### Twilio callbacks without provider resource IDs

Twilio form and JSON callbacks now retain the verified request signature as a fallback delivery identity when a callback has no MessageSid, CallSid, RecordingSid, or other native event ID. This keeps exact signed retries idempotent instead of accepting the signature but silently skipping the delivery ledger. Native SID-plus-status keys remain preferred so distinct message/call/recording state transitions are preserved.

### PayPal managed webhook endpoints

PayPal webhook endpoints are registered through the PayPal Webhooks Management API using a project-scoped encrypted PayPal app credential. LaylaFlow stores the provider-issued webhook ID and credential reference on the endpoint. Each incoming transmission must include the PayPal transmission ID, time, certificate URL, auth algorithm, and signature headers; the verifier rejects stale transmissions and certificate URLs outside PayPal's official certificate hosts, then calls PayPal's `/v1/notifications/verify-webhook-signature` endpoint. Only a `verification_status: SUCCESS` response is accepted. The signed payload's `event_type` is used for filtering and its event `id` is the retry-idempotency identity. Deleting the LaylaFlow endpoint also removes the remote PayPal subscription; the linked credential cannot be deleted while the endpoint exists. PayPal simulator mock events are intentionally not exposed through the generic test-event action because PayPal documents that mock webhook IDs cannot be verified through the postback verification API; use a real PayPal Sandbox delivery to validate end-to-end.
