# LaylaFlow AI — Phase 1 Completion Report

**Report date:** 2026-11-09  
**Branch:** `main`  
**Certification:** **NOT COMPLETE — runtime evidence and real provider billing evidence are outstanding.**

This report distinguishes repository implementation from executed verification. A test file, workflow step, or successful source inspection is not evidence that the test passed.

## Executive result

The Phase 1 core automation and production-foundation implementation has substantial code and test coverage in the repository. The local verification paths are implemented, including disposable Supabase, Redis-backed worker execution, authenticated two-user API scenarios, isolated two-browser E2E, instrumented AI provider calls, invoice import/reconciliation fixtures, monitoring tests, stale-worker recovery, and lease-concurrency tests.

**No runtime, browser, database, build, lint, or typecheck pass is claimed by this report.** The current execution environment can edit repository files through GitHub but cannot run the project's Bun/Docker/Supabase/PostgreSQL stack. Hosted Supabase remains intentionally unused.

## Gate-by-gate evidence

| Gate | Repository implementation/evidence | Actual verification state |
|---|---|---|
| 1. Worker crash and checkpoint recovery | `supabase/tests/0046_stale_execution_recovery.sql` covers safe checkpoint resume, persisted branch/context, reattachment to an existing child, ambiguous in-flight provider node outcome, and lease fencing. `scripts/e2e-smoke.mjs` covers concurrent depth-three parents with simultaneous persisted leaf execution during a twelve-second observation fixture and exact depth markers 1–3, depth-four rejection with a persisted non-retryable `SUBWORKFLOW_DEPTH` diagnostic, child failure propagation, repeated parent cancellation, direct repeated child cancellation with parent failure propagation, and hard worker termination/restart while a parent waits on a persisted child. The restart scenario now fails closed if its required worker PID file is absent. Worker catch preserves interrupted state for reconciliation; regression coverage in `src/__tests__/71-worker-uncertain-lease-recovery.test.ts`. | Implemented and wired; SQL/runtime failure-injection not executed here. |
| 2. Authenticated two-user and two-browser E2E | `scripts/e2e-smoke.mjs` provisions disposable local users and exercises authenticated workflow/idempotency/collaboration. `scripts/e2e-browser.cjs` runs isolated browser sessions. `scripts/test-runtime-local.mjs --browser` and CI `runtime-integration` wire the local stack. | Implemented and wired; not executed here. |
| 3. Instrumented AI paths | Local fake provider and assertions in `scripts/e2e-smoke.mjs` cover Agent Playground, RAG embedding/completion, workflow AI nodes, generation, explanation, diagnosis, knowledge ingestion, managed OpenAI integrations, and custom connector AI. Assertions inspect reservation-before-outbound, usage/request IDs, failure retention, and budget denial. | Implemented and wired; not executed here. |
| 4. Provider invoice reconciliation | Native OpenAI Cost CSV/JSON, Anthropic Cost JSON, AWS Bedrock CUR, and normalized invoice adapters; exact request matching, unmatched/ambiguous allocation, duplicate identity, signed credits/refunds/adjustments, and pricing profiles have source and synthetic fixtures. | Synthetic tests not executed here. Real provider exports/invoices, negotiated rate schedules, and provider account scope were not supplied; empirical reconciliation remains open. |
| 5. Local database, queue, monitoring, production-like smoke | `scripts/test-disposable-db.mjs`, `scripts/test-runtime-local.mjs`, monitoring HTTP/webhook tests, and CI local Supabase/Redis runtime job exist. CI now explicitly runs invoice classification SQL `0063` and effective-dated pricing SQL `0064`, as well as stale execution recovery and lease concurrency. | Implemented and wired; not executed here. |
| 6. Evidence-based completion report | This report records repository evidence and separates it from runtime and provider evidence. | Published; Phase 1 remains uncertified. |

## Verification commands

Run from a clean local checkout with Bun 1.3.4, Docker, Supabase CLI, PostgreSQL client tools, and project dependencies installed:

```bash
bun install --frozen-lockfile
bun run verifyProduction
bun run lint
bun run typecheck
bun test
bun run build
bun run test:phase1:local
bun run test:phase1:browser:local
```

The local runner refuses to operate unless `supabase/config.toml` identifies `laylaflow-ai-local`; it also refuses to reset an already-running local Supabase stack. Use disposable local services only. Do not configure hosted Supabase credentials or run remote migrations as part of Phases 1–5.

## Real billing evidence still required

Synthetic local-provider fixtures prove parser and reconciliation behavior against known test data; they do not prove provider export compatibility or the actual invoice amount owed. Before closing gate 4, provide sanitized, representative exports/invoices for each provider in use, including:
- OpenAI Costs API or official Cost CSV export, including pagination-complete report metadata and service period.
- Anthropic Organization Cost export with refresh timestamp, complete pagination, and settled service periods.
- AWS Cost and Usage Report / CUR 2.0 with Bedrock rows and export period.
- Third-party provider invoices, credits, refunds, taxes, fees, discounts, and adjustments where applicable.
- Trusted negotiated/regional/service-tier pricing schedules and account/project/workspace scope where those affect billed rates.

Remove API keys, credentials, customer content, prompts, outputs, and unrelated personal data before sharing. Do not invent request IDs for aggregate invoice lines; those remain unallocated when the provider export does not contain a stable join key.

## Phase 1 exit decision

Phase 1 can be marked complete only after:
1. All local quality, disposable database, runtime, and browser commands above pass on the same reviewed commit, with logs/artifacts retained.
2. Worker crash/checkpoint failure scenarios demonstrate that completed external side effects are not repeated and ambiguous outcomes are surfaced.
3. Authenticated two-user and isolated two-browser E2E pass against the disposable local stack.
4. Every governed AI route passes instrumented budget/usage/failure assertions.
5. Real sanitized provider exports and trusted pricing evidence reconcile, or any provider/account that cannot yet be validated is explicitly excluded from the production billing claim.
6. Any remaining failure is fixed and the full affected suite is rerun.

Until then, the honest status is **implementation and test harnesses in place; runtime certification and real-invoice validation pending**.

## Additional implementation update — 2026-11-09

The AI budget reservation path now stores operation/provider/model attribution in the same transaction as the budget reservation. Migration `0075_atomic_ai_budget_reservation_attribution.sql` introduces a service-role-only RPC that reuses the existing organization-level budget lock. Its disposable SQL regression verifies successful metadata persistence, denial without a reservation row, transactional rollback on invalid attribution, and role grants. Local and CI database runners invoke the test. The migration and tests are committed, but neither the SQL regression nor Bun tests were executed in this environment. This does not remove the separate gate for reconciling reservations retained after repeated post-provider finalization failures.

## Additional implementation update — 2026-11-09

Since the initial report, three more implementation areas have been added:

1. **Pending AI settlement recovery:** Migration `0076_ai_budget_pending_settlement.sql` adds a service-role-only RPC and bounded pending usage metadata. The shared AI finalizer stores sanitized usage evidence before pricing lookup and final settlement. The execution worker retries pending settlements across governed AI paths. Legacy workflow reservations are recovered only from durable successful node checkpoints; missing/running/error/unknown outcomes remain reserved.
2. **Timeout persistence:** Migration `0077_execution_timeout_snapshot.sql` stores the bounded 1–5 minute timeout setting. Queue publication recovery, stale-worker recovery, explicit retries and confirmed replays preserve it. Timeout and cancellation E2E cases assert that provider usage is not released as zero.
3. **Replay/retry safety:** Runtime E2E covers confirmed replay preserving branch decisions and skipped-step outcomes, pure-node failure retry, retry rejection after a completed AI provider call, inspection of a completed AI execution without another provider call or checkpoint mutation, and checkpoint resume without repeating a completed AI request.

The relevant SQL regressions are included in the local disposable database runner and CI database integration job. Unit and runtime tests are authored and wired but have **not** been run here. The timeout is a node-runner timeout setting, not a graph-wide wall-clock deadline. The Phase 1 certification decision remains **NOT COMPLETE** until disposable database/runtime/browser/quality suites pass and real sanitized provider billing exports and trusted pricing schedules are reconciled (or an unvalidated provider/account is explicitly excluded from the billing claim).

### Additional accounting safety correction — 2026-11-09

Migration 0076 was hardened at the database boundary. The shared finalizer now stores a bounded, allowlisted usage snapshot before reading provider/model attribution. The SQL function rejects arbitrary fields (including prompts), oversized payloads, malformed token counters, and invalid provider request IDs. Failed or usage-unreported calls derive pending token usage from the reservation row, so an incomplete caller value cannot release budget. Failure-injection and SQL regression cases were added. These tests remain unexecuted; the Phase 1 certification decision is unchanged.

### Additional AI accounting safeguard — 2026-11-09

The shared finalizer now persists billable token dimensions only when provider usage is explicitly complete. Missing usage-completeness metadata is normalized to unavailable; the full reservation stays charged and the cost estimate remains NULL rather than pricing partial input/output/cache/embedding counters. The local runtime fixture now supplies partial counters while marking usage unreported and asserts that all billable dimensions remain NULL. Migration 0076 also rejects a NULL settlement status. These tests remain unexecuted here.

### Additional AI recovery reliability update — 2026-11-09

The AI budget reconciliation sweep now records a durable attempt timestamp per reservation, orders by the oldest attempt, and retries unresolved rows after a grace period. This prevents a repeatedly failing or ambiguous first batch from starving later reservations. A 101-row unit regression and SQL timestamp lifecycle test were added. They are committed and wired but not executed here.

## Additional implementation updates — 2026-11-09

### Native invoice import identity and validation hardening

- Native OpenAI Cost CSV, OpenAI Costs API JSON, Anthropic Cost API JSON, and AWS Bedrock CUR rows without provider line IDs now use deterministic SHA-256 identities from canonical billing dimensions. Reordering an export no longer creates new line identities.
- Repeated rows with identical dimensions receive deterministic occurrence suffixes ordered by signed micro-USD amount. Amount is excluded from the fallback identity, so a revised amount for the same billing dimensions reuses the same identity and is rejected by the database's immutable invoice-fact conflict check instead of being imported as a second charge.
- Anthropic report refresh timestamps remain freshness-validation inputs but are no longer persisted as invoice dimensions; refreshing an unchanged report does not create a false invoice conflict.
- OpenAI Cost CSV and Anthropic Cost API mappers reject malformed supplied bucket timestamps. Only omitted optional timestamps may use the explicitly supplied service-period fallback.
- Regression coverage now includes export row reordering across all native mapper paths, identical repeated rows, revised charge amounts, Anthropic refresh timestamp changes, and malformed-versus-omitted time boundaries.

**Changed files:** `src/lib/ai-provider-export-mappers.ts`, `src/__tests__/46-ai-invoice-reconciliation.test.ts`, `docs/AI_INVOICE_RECONCILIATION.md`, `docs/PHASE_1_PRODUCTION_FOUNDATION.md`, `docs/REMAINING_WORK_ALL_PHASES.md`.

**Verification boundary:** regression tests are authored but have not been executed in this environment. No CI was run, no hosted Supabase was connected, and no remote migration or deployment was performed. Phase 1 remains uncertified pending the full local/disposable runtime and billing evidence already listed above.


### Additional AI settlement recovery hardening — 2026-11-09

Concurrent workers previously could read the same overdue reservation and both mark it as attempted. The recovery scan now uses a compare-and-set claim based on the previously observed `reconciliation_checked_at` timestamp and the grace cutoff. This prevents duplicate workers from processing the same reservation in one recovery window while retaining the existing retry behavior for unresolved reservations.

**Changed files:** `src/services/ai-budget.ts`, `src/__tests__/43-ai-governance-budget.test.ts`, `docs/PHASE_1_PRODUCTION_FOUNDATION.md`, `docs/IMPLEMENTATION_STATUS.md`.

**Verification boundary:** regression assertions are authored but have not been executed. No CI or hosted Supabase was used. Phase 1 remains incomplete.


### Additional monitoring security hardening — 2026-11-09

The health monitor now redacts credentials embedded in arbitrary-scheme URLs (including PostgreSQL connection URLs), common secret-bearing query parameters, JWT-shaped values, OpenAI/Anthropic API-key prefixes, and AWS access-key identifiers before sending diagnostic data to alert webhooks. A regression test exercises these shapes against the actual webhook payload.

**Changed files:** `scripts/lib/health-monitor.mjs`, `scripts/monitor-health.test.mjs`, `docs/PHASE_1_PRODUCTION_FOUNDATION.md`.

**Verification boundary:** test authored but not executed. No CI or hosted monitoring endpoint was used. Phase 1 remains incomplete.


### Additional AI provider-path coverage — Gemini custom REST connector — 2026-11-09

Recognized Gemini `generateContent` custom REST connector requests now enter the shared organization AI budget ledger before outbound execution. The adapter enforces a bounded output-token allowance and settles prompt/candidate token counts from the provider's `usageMetadata`; incomplete usage retains the conservative reservation. A regression contract checks the recognition, extraction and reservation ordering.

**Changed files:** `src/services/node-executor-registry.ts`, `src/__tests__/45-ai-cost-accounting.test.ts`, `docs/PHASE_1_PRODUCTION_FOUNDATION.md`, `docs/IMPLEMENTATION_STATUS.md`.

**Verification boundary:** regression contract authored but not executed. No CI, hosted Supabase, or real Gemini provider request was used. Phase 1 remains incomplete.


### Gemini usage reconciliation hardening — 2026-11-09

The Gemini custom-connector adapter now accounts for thinking tokens and cached-content tokens, and validates provider total-token consistency. Invalid or incomplete usage is not silently converted into a lower cost: the settlement is marked incomplete and retains the conservative reservation. Regression assertions authored; not executed. This does not establish Phase 1 completion.


### 2026-11-09 — Preserve successful metered integration results during ledger outages

- **Defect fixed:** a metered OpenAI/Anthropic integration could successfully receive a provider response, then lose the returned output if usage settlement failed. The catch path also attempted to finalize that successful request as failed, risking budget release and encouraging a duplicate provider request.
- **Implementation:** distinguish a completed provider response from a provider-operation failure. If settlement fails after a successful response, preserve the provider data in the returned result, mark the result non-retryable with `AI_USAGE_FINALIZATION_FAILED`, and leave the reservation pending for the durable AI budget reconciliation worker. Only provider-operation failures are finalized as failed.
- **Regression coverage:** `src/__tests__/97-ai-model-gate-integrations.test.ts` injects a usage-ledger failure after a successful provider response and asserts output preservation, one provider call, non-retryable status and a still-reserved budget row.
- **Changed files:** `src/services/integration-manager.ts`, `src/__tests__/97-ai-model-gate-integrations.test.ts`.
- **Verification:** tests authored, not executed. No CI, hosted Supabase, live provider or remote migration was used.


## 2026-11-17 — Disposable database test-list integrity

- **Defect fixed:** the disposable PostgreSQL runner listed `supabase/tests/0079_review_digest_counts_run_requests.sql` twice, so the same SQL test was executed twice in one database run and inflated the reported test-file count.
- **Implementation:** removed the duplicate entry and added a fail-fast uniqueness check over the SQL test list. Future duplicate entries now stop the run with the offending paths rather than silently repeating a test.
- **Changed file:** `scripts/test-disposable-db.mjs`.
- **Commit:** `98c85a5cca9a476baabb1ab517720ce3e599c6f9`.
- **Verification:** source change committed. The project runtime is not mounted in this session, so Bun/Docker/Supabase/PostgreSQL tests were not run. This is a test-runner correction, not evidence that the disposable database suite passed. Hosted Supabase and remote migrations were not used.


### 2026-11-17 — Disposable database runner preflight hardening

- Moved the disposable SQL test inventory to the runner's preflight section, before any local Supabase startup or database reset.
- Added checks that every listed SQL test path exists and that the inventory contains no duplicates. Missing or repeated test files now stop execution before destructive setup begins.
- The runner remains restricted to `laylaflow-ai-local` and checks Docker/Supabase/PostgreSQL prerequisites before starting services.
- **Changed file:** `scripts/test-disposable-db.mjs`.
- **Commit:** `ac4cf7c7c7a9d7c070d51c02177274f51e90ce2a`.
- **Verification:** fetched the committed file and confirmed the duplicate/missing-file guards occur before `supabase start`; the inventory contains 26 unique SQL test paths. No local Bun/Docker/Supabase/PostgreSQL runtime is available in this session, so execution and SQL results remain unverified. No hosted Supabase or remote migration was used.


### 2026-11-17 — Strict provider invoice CSV quoting

- **Defect fixed:** the shared provider-export CSV parser accepted quote characters inside unquoted fields and arbitrary trailing characters after a quoted field. This could silently normalize malformed financial export rows into different values.
- **Implementation:** the parser now rejects quotes in unquoted fields and any non-delimiter characters after a closing quote. Proper quoted commas, escaped double quotes, CRLF, and multiline quoted values remain supported.
- **Regression coverage added:** malformed quote inside an unquoted OpenAI field; trailing characters after a closing quote; valid quoted comma plus escaped quotes; malformed AWS Bedrock CUR field through the same parser.
- **Changed files:** `src/lib/ai-provider-export-mappers.ts`, `src/__tests__/46-ai-invoice-reconciliation.test.ts`.
- **Commits:** parser `2ef0c62cf250f0d519847181f521614422c1340f`; regression tests `ad8cd9cf1de752d4ac14ec5f60efe5b78b043751`.
- **Verification:** fetched both committed files from `main` and confirmed the parser guards and regression cases are present. Bun test execution was not available in this session; tests are added but not reported as passing. No provider invoice data was imported and no hosted Supabase was accessed.


## 2026-11-17 — Provider usage alias conflict protection

- **Defect fixed:** provider usage objects can expose the same token counter through multiple SDK/API aliases (for example, `prompt_tokens` and `promptTokens`). The shared AI budget code previously selected the first parseable alias, silently accepting contradictory or malformed secondary values as reliable usage. This could understate token usage and produce a misleading cost estimate.
- **Implementation:** validate all supplied aliases for total, input, output and embedding counters. Conflicting or malformed aliases now make workflow fallback conservative (retain the full reservation) and make extracted usage incomplete, preventing token-derived cost pricing. Valid single-alias and matching-alias usage remains supported.
- **Regression coverage:** added cases for contradictory prompt-token aliases and a malformed secondary input-token alias; both must mark usage unreported and avoid returning a trusted input/output split.
- **Changed files:** `src/services/ai-budget.ts`, `src/__tests__/46-ai-invoice-reconciliation.test.ts`.
- **Commits:** `580cb035e32d6cdf97f60eb22aabed225381fe2d` (service), `51a9f8e5b4b7ed787db623bcfa4139355007eab0` (regression tests).
- **Verification:** both changes were fetched back from `main` and the expected implementation/test anchors were confirmed. Tests were authored but not executed in this session (no local Bun runtime). No provider invoice was imported and no hosted Supabase or remote migration was used.


- **Follow-up recovery coverage:** added a legacy workflow-checkpoint reconciliation case proving contradictory snake_case/camelCase prompt-token counters retain the full reservation and persist no partial token split or estimated cost. Commit: `57cbce8eccde0c98fa5c0dd2325ed5b96c69c98b`. Test authored, not executed.


## 2026-11-17 — Reject inconsistent provider total-token arithmetic

- **Defect fixed:** provider usage aliases were checked for conflicts within each counter, but the provider's reported `total_tokens` was not checked against the separately reported input plus output counters. A response such as 120 input + 80 output + total 5 could therefore understate the workflow budget charge while still appearing to contain complete usage.
- **Implementation:** workflow token accounting now retains the full reservation when a supplied total contradicts the supplied input/output pair. Shared usage extraction marks the response incomplete and clears the token split on either an understated or overstated total. When the counters agree, existing accounting behavior is preserved. Embedding usage remains a separate additional counter in workflow reservation accounting.
- **Regression coverage:** added consistent, understated and overstated total-token cases, plus a legacy workflow checkpoint recovery test proving the full reservation is retained and no partial estimate is recorded for contradictory totals.
- **Changed files:** `src/services/ai-budget.ts`, `src/__tests__/46-ai-invoice-reconciliation.test.ts`, `src/__tests__/98-workflow-ai-budget-reconciliation.test.ts`.
- **Commits:** `d37f426f4703712b67aa842650dc0333e87401f6` (service), `dc2c879fbf1c6cce00d9deeeae68b5fc9af2ed91` (attribution tests), `0fd15e56b87583bbc4e68c7f8c5c88c5ba532eaa` (recovery test).
- **Verification:** all three source/test files were fetched back from `main` and the new implementation/test anchors confirmed. Tests were authored but not executed in this session. No invoice was imported and no hosted Supabase or remote migration was used.


## 2026-11-17 — Repair sub-workflow recovery after trigger-data encryption

- **Defect fixed:** migration 0057's stale-parent recovery function identified a persisted child by applying JSONB containment to `executions.trigger_data`. Migration 0101 explicitly moves child-parent lookup to the plaintext/indexed `parent_execution_id` and `parent_node_id` columns because trigger_data may be encrypted. With encrypted trigger_data, a parent worker crash while waiting for its child was misclassified as an unknown provider side effect and failed instead of safely reattaching to the existing child.
- **Implementation:** new migration `0108_encrypted_subworkflow_parent_recovery.sql` replaces the function lookup with exact project + parent execution + parent node matching on the dedicated relationship columns. Provider/action nodes remain fail-closed with unknown outcomes. Existing function privileges are retained explicitly.
- **Regression coverage:** updated `supabase/tests/0046_stale_execution_recovery.sql` to represent an encrypted/opaque trigger_data value while storing the relationship in the dedicated columns. The parent recovery assertion now exercises the post-0101 storage contract rather than plaintext-only fixture data.
- **Changed files:** `supabase/migrations/0108_encrypted_subworkflow_parent_recovery.sql`, `supabase/tests/0046_stale_execution_recovery.sql`.
- **Commits:** `fc691e317acda417ddfff48d4d60b09a50cd8ecb` (migration), `a2739bf2c9bb59ca32dc979bdefe632e00c117e1` (SQL regression).
- **Verification:** both files fetched back from `main`; the new function uses the dedicated relationship columns and the SQL test fixture uses opaque trigger_data. The SQL test was not executed here; local disposable PostgreSQL/Supabase runtime is unavailable. No hosted Supabase or remote migration was used.

- **Production verification guard:** `scripts/verify-production.mjs` now requires the encrypted-parent-recovery migration to query `parent_execution_id` / `parent_node_id`, forbids the old ciphertext-incompatible JSONB lookup, and requires the opaque-trigger-data SQL fixture. Commit: `fd0923b1ef99f13d4de96c78515cd9cac38f9944`. Static guard added; script not executed here.


## 2026-11-17 — Recover legacy encrypted child-workflow links

- **Follow-up defect found:** migration 0101 adds dedicated parent-link columns and backfills plaintext trigger_data rows, but explicitly cannot decrypt rows that were already encrypted before that migration. Migration 0108 correctly queries the dedicated columns; however, those older encrypted child rows could still have NULL parent links and would be misclassified during parent-worker recovery.
- **Implementation:** `src/services/execution-worker.ts` now detects a reclaimed parent with a running sub-workflow node and repairs legacy child links before calling `reconcile_stale_execution`. It decrypts only project-scoped rows with incomplete relationship columns, requires both parent execution and node identifiers, refuses conflicting half-links, uses conditional updates to avoid overwriting concurrent repairs, and keyset-paginates by child execution ID so rows updated during the scan do not cause later rows to be skipped. Rows that cannot be decrypted are left untouched and recovery remains fail-closed.
- **Regression coverage:** `src/__tests__/71-worker-uncertain-lease-recovery.test.ts` now asserts decryption, project scoping, conflict protection, keyset pagination, and that repair occurs after lease claim but before SQL reconciliation. `scripts/verify-production.mjs` guards the worker repair path and regression test.
- **Changed files:** `src/services/execution-worker.ts`, `src/__tests__/71-worker-uncertain-lease-recovery.test.ts`, `scripts/verify-production.mjs`.
- **Commits:** `ce2bbc42b253beb92e82eb8759fc38281845b7be` (initial repair), `a695b2897086d5be5237649a9937e0c62ed4f2b2` (race-safe pagination/update), `c094c0b80a66b51fbfece9318cdb89cbe42b1542` (recovery integration), `731f0fc32c3262c7e398a5e9a41317cc716a8fda` (limit scan to waiting parents), `b90731b7242a63496ee5d18f9afb4d017a495603` (query result handling), `8408763972fa85279792bc55f76604e20e91a9e9` (regression test), `6e37ed38d09f872ddea74d22b0c5165f1d261ec7` (production verification guard).
- **Verification:** changed source, test, and verifier fetched back from `main`; no Bun, TypeScript, PostgreSQL, or runtime test was executed in this session. No hosted Supabase was connected and no remote migration was applied.


## 2026-11-17 — Reject orphaned resume checkpoints

- Fixed `src/services/execution-resume.ts`: a carried successful/skipped checkpoint must map to a node in the source execution's saved workflow snapshot. Previously, a missing source node was silently ignored during comparison, allowing an orphaned checkpoint to be carried if its ID matched a node in the current workflow.
- The guard now rejects missing source nodes and reports the current node label/type when available, otherwise the orphaned ID.
- Added regression coverage in `src/__tests__/137-resume-execution.test.ts` for both a coincidental current-node ID match and a fully orphaned ID.
- Commits: `d016b2f5ad03b8315353b3836860b0b19894a3da` (implementation), `937b50c675df1e5bde5afa50e14597d935086201` (tests).
- Verification: source and test changes committed to `main`; Bun tests, full typecheck, PostgreSQL, and runtime recovery tests were not executable in this session. No hosted Supabase, remote migration, or deployment was used.


## 2026-11-17 — Generic HTTP write 5xx outcomes fail closed

- Found that `http_request` returned every non-redirect HTTP response as a successful node result, including 5xx responses for POST/PUT/PATCH/DELETE. That could checkpoint an ambiguous external write as success and bypass the existing retry/reconciliation protections.
- Updated `src/services/node-executors/http.ts` to return `PROVIDER_OUTCOME_UNKNOWN` with `retryable: false` for write-method 5xx responses. The node is no longer represented as successful; operators must reconcile the target system before retrying. Read-only requests and non-5xx response handling are unchanged.
- Added a regression contract in `src/__tests__/55-checkpoint-and-action-identity.test.ts` and a production-verifier invariant in `scripts/verify-production.mjs`.
- Commits: `d812d0da45dd2f25ddea40ba644846f9f88b4e16` (executor), `54696bac74f43293ab6582af7f7a4b860ab70b8e` (test), `ac6166a255b3913d0682cbf8f5d9c0e1f31ce094` (verifier).
- Verification: changes committed to `main`; tests and verifier were not executed in this session. No hosted Supabase, remote migration, or deployment was used.

- Follow-up hardening: the 5xx write classification was moved to immediately after redirect handling, before response-body consumption. A truncated/failed 5xx response body therefore cannot prevent the ambiguous outcome from being recorded. Commit: `9c3a2d087dc84762a061a057f513429245d35d33`.


## 2026-11-17 — Preserve unknown outcomes for HTTP write transport failures

- **Follow-up defect found:** after an HTTP write was dispatched, a socket/timeout/connection exception was rethrown and the node runner classified it as a generic retryable error. A failure while reading a successful or error response body could do the same. Neither case proves the remote side effect was not committed, so the failed workflow could be offered an unsafe full-workflow retry.
- **Implementation:** `src/services/node-executors/http.ts` now maps non-URL-safety transport failures for POST/PUT/PATCH/DELETE to `PROVIDER_OUTCOME_UNKNOWN` with `retryable: false`. It also applies the same fail-closed classification if a write response body cannot be consumed completely, retaining the received HTTP status where available. GET/HEAD/OPTIONS transport failures retain their existing retry behavior; unsafe URL rejections remain definitive and non-retryable.
- **Regression coverage:** `src/__tests__/55-checkpoint-and-action-identity.test.ts` asserts both transport and response-body ambiguity paths. `scripts/verify-production.mjs` now guards both classifications.
- **Commits:** `e7cf459d1bf530a8ad6196c1448fe4afb689357c` (executor), `98d85c30446b640d471b3b21191e08e0db0b3b88` (test), `4dee0cf95e2b3407d7d64ef654c1caf61688ca87` (verifier).
- **Verification:** changes committed to `main`; source read-back and test/verifier presence checks are pending. Bun tests and runtime HTTP fault-injection were not executable in this session. No hosted Supabase, remote migration, or deployment was used.

- **Additional response-path hardening:** write redirects and responses whose bodies exceed the 2 MiB inspection limit are also recorded as `PROVIDER_OUTCOME_UNKNOWN`, because the executor cannot safely infer whether the external action was performed from an incomplete response. Regression and production-verifier guards cover both paths. Follow-up commits: `c541815eb0feac1b6704b39d0d4cddfca7ff176c` (executor), `e9497673e594b998afe516a4b93be112c321ce40` (test), `b3cbdcdeb4279fb183aa72c5737b8c3d32889830` (verifier).
