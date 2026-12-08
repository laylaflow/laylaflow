# Codebase audit

Read-only audit of main at c36b8ec. Nothing was changed in the code. Every finding below was checked against the source, and each says what was checked. "Confirmed" means the evidence is in the code, not guessed.

## Resolution status (2026-11-18)

Every finding above has been dealt with on main. Details for each are in docs/IMPLEMENTATION_STATUS.md.

| # | Finding | Outcome |
|---|---------|---------|
| 1 | S3 backup did nothing | Real upload implemented (fixed in parallel by the other author, checked and completed) |
| 2 | Audit chain not switched on | All writers chained, concurrent writers retry on a unique index (0107), verifier endpoint added |
| 3 | Connector manifest check unused | Fixed by the other author; the marketplace install path was not re-verified by me |
| 4 | Form trigger unconnected and unsafe | Rebuilt: public page at /f/{path}, submit route, editor settings, escaping by construction, rate limits, honeypot |
| 5 | Two pin systems | New one removed, the working `data.pinned` kept |
| 6 | AI chat unmounted | Mounted next to Simple in the canvas top bar, reviews before applying |
| 7 | Install count never rose | Atomic database function (0106) |
| 8 | Lint errors | Cleared; lint is clean |
| Low | Env vars, stale doc names, unused files | `.env.example` completed, PHASE_4 migration names fixed, unused files removed, rate-limit module wired into Workflow Doctor |
| Extra | Docs chatbot open to anyone on the platform AI key | Signed-in only, inside the organization's AI budget |
| Extra | Docs chatbot button never mounted (found in the final scan) | Mounted in the signed-in app shell (not on the canvas) |
| Removed | Workflow parameters (never used) | Removed for now, by decision |

Final check: typecheck clean, lint clean, all tests pass. A scan for source files nothing imports finds only the stock UI component library parts (src/components/ui).

Update 2026-12-05: migrations 0094 to 0225 are applied to the live `laylaflow` Supabase project and the product has been run with real sign-ins and automation (see the live-state section in docs/IMPLEMENTATION_STATUS.md). The five that were missing (0209, 0210, 0226, 0229, 0231) were applied the same day. Still open: the payment, webhook, schedule and integration paths have no live rows, so they are not proven live.

## Fixed (security pass, after the audit)

- SSRF/DNS rebinding on model-provider calls: every provider request (ai-orchestrator `providerFetch`, rag-service embeddings, node-executor-registry OpenAI node + ai_agent node; custom-connector AI-aware path was already safeFetch) is sent through `safeFetch` (src/lib/safe-fetch.ts), which resolves the host once, validates every DNS answer and connects to that IP. Standalone `assertSafeOutboundUrl` checks are kept as defense in depth. Tests: 68-safe-fetch-call-sites, 70-gemini-provider.
- Webhook replay protection defaults to timestamped HMAC; native GitHub/Shopify delivery IDs are not trusted because they are not covered by the body HMAC. The verified GitHub/Shopify body signature is the fallback dedupe key, while signed payload event IDs and Telegram `update_id` are preferred when available. Legacy body-only HMAC is rejected unless `WEBHOOK_REQUIRE_TIMESTAMP=false` (explicit, logged opt-out) — `src/services/webhook-handler.ts`. Tests: `62-webhook-replay-protection`.
- Paystack webhook replay guard: sha256 of the verified raw body is recorded in `public.paystack_webhook_events` (migration 0100, service-role only); duplicates answer 200 without re-processing, unrecordable events fail 500 — src/app/api/v1/billing/paystack/webhook/route.ts. SQL test supabase/tests/0100, wired into CI.
- Credential encryption rotation: versioned envelope `v1:<keyId>:<iv>:<authTag>:<ciphertext>` (keyId = first 8 hex of sha256 of the key hex) in src/services/data-encryption.ts + src/services/credential-vault.ts; decrypt uses the key ring (current key + `CREDENTIAL_ENCRYPTION_PREVIOUS_KEYS`), legacy envelopes still decrypt, unknown keyId fails closed; optional AES-GCM AAD `context` parameter (constant default, row-binding left for future use). Tests: 133-data-encryption.

## What is healthy

- Typecheck: clean.
- Tests: 2,301 pass, 0 fail, across 237 files.
- Lint: 3 errors, 149 warnings. The warnings are unused variables and unused disable comments. The 3 errors are listed under finding 8.
- Tables: every table the code reads or writes exists in a migration.
- RPCs: every database function the code calls is defined in a migration, except one (finding 7).
- API routes: 118 routes. `createHandlers` authenticates every request by default (src/lib/api-handler.ts, `extractAuthContext`), so routes that look unauthenticated in a text search (circuit-breakers, encryption/status, marketplace/categories) are protected. The ones that are open on purpose are the OAuth callbacks, `auth/oauth`, `auth/verify`, `docs` and the webhook ingress. The webhook ingress and the billing routes were reviewed earlier; the OAuth callbacks and `docs` were not reviewed in this pass.
- Leftover markers: no TODO or FIXME comments in the source. The only "placeholder" admission is finding 1.

## High: the docs say it works, the code does not

### 1. Workflow backup to S3 does nothing (confirmed)

src/services/backup-sweep.ts, `backupToS3` (lines 133 to 147). The default destination is S3 (`BACKUP_DESTINATION ?? 's3'`). The function builds a URL, writes a log line "Backup: writing to S3" and returns. No request is sent. The comment says the real upload is "deferred to a future commit". The sweep then treats the backup as done.

Effect: anyone who turns on backups with the default settings believes their workflows are backed up and they are not. The GitHub destination does send a real request.

Suggested fix: either implement the upload (S3 request signing, or an S3-compatible client) or make `backupToS3` throw "not implemented" so a failure is visible, and default the destination to GitHub until S3 exists.

### 2. Tamper-evident audit log is not switched on (confirmed)

src/services/audit-log-chaining.ts defines `writeChainedAuditLog` and `verifyAuditChain`. Nothing outside the test file imports it. All 9 production callers use the plain `writeAuditLog`, and the automatic audit entries in api-handler.ts use that too. So `entry_hash` and `prev_hash` (migration 0096) stay empty for every row.

docs/PHASE_4_ENTERPRISE.md marks "Audit log hash chaining (SOC 2 tamper-evident)" as Complete. It is not complete: the table has the columns, but no row is ever chained.

Suggested fix: route `writeAuditLog` through the chained writer (the plain one stays as fallback if chaining fails), add a way to run `verifyAuditChain`, and then the claim is true. Chaining writes need care under concurrent requests (two writes for one org at the same moment), so that needs a test.

### 3. Connector safety check is not called by anything (confirmed)

src/services/extension-security.ts, `validateConnectorManifest`, blocks internal URLs and suspicious field names. docs/PHASE_5_ECOSYSTEM.md lists it as Complete and says it blocks SSRF. There is no caller in src/app or src/services; only a test uses it. Custom connector URLs have their own check (src/services/custom-connector-url.ts), so internal addresses may still be blocked for those, but I did not verify that the marketplace publish and install path is covered.

Suggested fix: call it where a marketplace listing is published and installed, then check what custom-connector-url already covers.

## Medium: features that were added but are not usable

### 4. Form trigger is not connected, and its page builder is unsafe (confirmed)

src/lib/form-trigger.ts has `buildFormHtml`, `parseFormFields` and `validateFormSubmission`. Only a test imports them. There is no route that serves a form, no node setting in the editor for form fields, and the webhook ingress has no form handling. The commit message for aacaf5b says the form trigger was added.

Separate and worse for later: `buildFormHtml` puts field names, labels and select options into the HTML without escaping (the page title and description are escaped, the fields are not). If this is ever served on a public URL, a workflow editor could inject script into the page that outside visitors load.

Suggested fix: do not wire it up as is. Escape every value first, add a test with hostile labels, then build the route and the editor settings as one slice.

### 5. Data pinning does not do what it says (confirmed)

- Nothing in the engine reads `__pinnedOutput` (searched src/services and src/app). So pinning a node does not stop its live call.
- `DataPinningButton` (src/components/canvas/data-pinning-button.tsx) is not imported anywhere. Only the badge overlay is on the canvas.
- There are two pin systems: the older `data.pinned` (src/lib/node-test.ts, used by the node test panel) and the new `data.__pinnedOutput` (src/lib/data-pinning.ts). They do not know about each other.

Suggested fix: pick one system. The older one already works in the test panel. Either remove the new one, or move the new one onto the old key and make the engine use it for test runs only.

### 6. AI chat mode is not mounted (confirmed)

src/components/canvas/ai-chat-mode.tsx exports `AiChatMode` and nothing imports it. This was true when it was added (the canvas-editor change in aacaf5b only added the wizard, not the chat), so it was never reachable. The simple wizard is mounted and works.

Suggested fix: decide where it lives (a button next to Simple) and mount it, or delete it.

### 7. Marketplace install count never goes up (confirmed)

src/services/marketplace-service.ts line 297 calls the database function `increment_install_count`, which is not defined in any migration. The code has a fallback that updates the row directly, but that fallback sits in the `.then` failure handler. Supabase returns an `{ error }` object when a function is missing instead of throwing, so the fallback never runs.

Suggested fix: add the function in a migration, or just do the direct update and drop the RPC. Simplest is the direct update. It is also not atomic (two installs at once can lose one), so the migration version is better.

### 8. Three lint errors left on main (confirmed, known)

- src/components/canvas/data-pinning-button.tsx: hooks called after an early return. This file is also unused (finding 5).
- src/components/canvas/node-comments-overlay.tsx: state set inside an effect.

Suggested fix: removing the pin button with finding 5 clears the first one. The comments overlay needs a small rewrite.

## Low

- Documentation drift: PHASE_4_ENTERPRISE.md lists `0085_audit_log_chaining.sql`. The file is now `0096_audit_log_chaining.sql` after the renumbering. The same doc may mention other renumbered files.
- Environment variables used in code but missing from `.env.example`: APP_URL, DATA_ENCRYPTION_KEY, BACKUP_ENABLED, BACKUP_DESTINATION, BACKUP_S3_BUCKET, BACKUP_S3_PREFIX, BACKUP_GITHUB_REPO, BACKUP_GITHUB_PATH, BACKUP_GITHUB_TOKEN, BACKUP_SCHEDULE_HOURS, MCP_ALLOWED_ORIGINS, MCP_RATE_LIMIT_PER_MIN, EXEC_RATE_LIMIT_PER_MIN, LAYLAFLOW_LOCAL_AI_BASE_URL (legacy alias: LAYLAFLOW_LOCAL_AI_BASE_URL), AI_BUDGET_RECONCILIATION_INTERVAL_MS, GMAIL_SENDER, WEBHOOK_STALE_THRESHOLD_HOURS, LOG_LEVEL, SALESFORCE_INSTANCE_URL. (E2E_*, S3_TEST_BUCKET, SLACK_BOT_TOKEN, HOME, PATH and NEXT_PHASE are test or system values and do not need entries.) The Paystack variables are documented.
- Unused code: src/lib/config.ts, src/services/index.ts, src/services/rate-limit-awareness.ts have no importer. The agent-eval-* files are used only by tests and the capture script, which is fine.
- Node types with no runtime: `loop` is rejected by the validator on purpose (legacy). `chat_model` is a canvas sub-node setting and is not a runnable step. Both known and intended.
- 149 lint warnings, mostly unused variables, for example in integration-manager.ts and node-executor-registry.ts.

## Not covered

- Nothing was run against real services (Google, Slack, Gmail, GitHub, Zendesk, Freshdesk, Help Scout, Paystack, AI providers). Everything passes against fakes only.
- Migrations 0094 to 0099 have not been applied to any database.
- Pages and components were checked for being mounted, not for how they look or behave in a browser.
- The external workflow importer is mounted and its route is behind `createHandlers`; its conversion logic was not reviewed line by line.

## Suggested order

1. Findings 1, 2 and 3: the docs claim these work and they do not. Small fixes, high trust cost if left.
2. Finding 7: a few lines.
3. Findings 5 and 6: decide keep or delete, then finish or remove.
4. Finding 4: only with the escaping fixed, as one slice.
5. Finding 8 and the low items.


## Webhook provider event-header trust boundary — 2026-11-20

- GitHub `X-GitHub-Event` and Shopify `X-Shopify-Topic` are not included in the provider body HMAC. A valid signed body could therefore be paired with a different event header.
- The webhook handler no longer uses either header for local event-filter decisions. GitHub events and Shopify topics are enforced by their managed provider subscriptions; the existing reconciliation actions check and restore provider-side configuration.
- Stripe's payload `type` and Telegram's update property are part of the authenticated payload and remain eligible for local event filtering.
- The Webhook Triggers UI now explains that GitHub/Shopify event selection is enforced remotely and that their headers are informational metadata, not local security filters.
- Regression tests cover valid signed GitHub and Shopify payloads accompanied by mismatched event headers.


## Webhook delivery identity and ledger integrity — 2026-11-21

- Migration `0138_webhook_delivery_identity_ledger.sql` adds a SHA-256 fingerprint of the authenticated idempotency identity and a separately labelled, untrusted provider transport ID.
- GitHub and Shopify delivery headers are recorded only as diagnostic metadata. The handler continues to derive the reservation key exclusively from authenticated payload identity or verified signature material.
- The delivery history endpoint scopes original executions and retries to the webhook's project. Retry executions remain attached to the original execution through `replay_of` and are displayed inside the original provider-delivery record.
- The workspace displays the fingerprint (not the raw idempotency key) and labels provider transport IDs as unverified.
- Regression tests and production static-verifier checks were authored. They have not been executed; TypeScript, PostgreSQL/RLS, runtime integration, build, browser E2E, and deployment remain unverified. Supabase remains inactive and migration 0133 has not been applied.


## Webhook retry lineage — 2026-11-21

- The delivery history endpoint previously showed only the newest direct retry of the original execution. A retry of that retry was not visible under the original provider delivery.
- History now walks nested `replay_of` descendants with project-scoped queries, cycle protection, a 20-level / 500-descendant bound, with parent IDs queried in batches of 50, and an explicit truncation indicator.
- The Webhook Triggers workspace displays every returned retry with depth, execution ID, timestamp, and status beneath its original delivery.
- Retry creation remains protected by the unique `(replay_of, retry_request_key)` index and the execution engine's unique-conflict lookup, so concurrent requests with the same key converge on one durable execution.
- Regression coverage added in `64-webhook-retry-lineage.test.ts`; production static verifier updated. Runtime tests, TypeScript, build, database/RLS, and deployment remain unverified.
