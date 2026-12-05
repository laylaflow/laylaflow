# LaylaFlow AI — Remaining Work Across All Phases

## Verified live state — 2026-12-05 (supersedes every "no hosted Supabase" / "tested against fakes only" statement below)

The owner runs LaylaFlow against a real hosted Supabase project (`laylaflow`, eu-west-1, Postgres 17, status ACTIVE_HEALTHY, created 2026-11-22) with real sign-ins and real automation. Older records in this register that say there is no hosted database, that migrations were never applied, or that nothing ran against real services describe the state at the time they were written. They are kept as history and are no longer current.

Checked directly against the live project on 2026-12-05:

- [x] Every migration in `supabase/migrations/` (0001 through 0231) is applied; several were applied under timestamped names. Row-level security is enabled on every public table.
- [x] Real data exists: 6 organizations, 6 profiles and members, 15 workflows with 38 versions, 10 executions (6 completed, 3 cancelled, 1 waiting), 24 node executions, 6 human approvals, 1 stored credential, and a working Virtual Office (5 agents, 10 desks, 3 office runs, 51 desk events).
- [x] Audit chain is on: all 110 audit rows carry chain hashes (first row 2026-11-24, latest 2026-12-04).
- [x] Supabase security advisor: no errors. Warnings: `is_org_member(text)` is executable by signed-in users as SECURITY DEFINER, and leaked-password protection is off. Info only: 90 tables have RLS on with no policies (intended: they are reached only through the service role).

Applied to the live database on 2026-12-05 (they were missing before; each verified by checking the new functions and columns afterwards): 0209 `event_subscription_url_check`, 0210 `event_delivery_worker_fencing`, 0226 `workflow_draft_publish` (all 15 existing workflows were backfilled with a published snapshot; none has an unpublished draft), 0229 `branch_parallel_node_start`, and 0231 `breakpoint_pause_resume`. The repo copy of 0231 had a wrong argument list in its revoke/grant lines for `pause_execution_for_breakpoint` (it would have failed); the repo file is corrected and the live database holds the corrected version.

Not yet exercised on the live project (tables are empty): Paystack, Flutterwave and M-Pesa payment events, webhook deliveries, workflow schedules, connected integrations, the knowledge base, API tokens, MCP servers and data stores. Treat those paths as implemented and unit-tested but not proven live.


**Repository:** `jyinka66/laylaflow`  
**Working branch:** `main` (direct commits only)  
**Status date:** 2026-11-21  
**Implementation-status update commit:** `ed3ec1ca3518d1ab4a5230d0ba103e170145fceb`  
**Latest inspected product-code checkpoint:** `0090485c0eab88f38c9ca1018918e6b7ca52c750` (Flight Path connector tests and implementation read-back)

This is the master remaining-work register. It distinguishes implemented foundations from work not yet started or not yet proven. It is deliberately scoped to the five previously requested LaylaFlow AI expansion phases. It is not authorization to replace existing subsystems or add unrelated product features.

## Phase 1 database verification — 2026-11-21

- [x] Repository inventory: 138 Supabase migration files through version 0139; no duplicate numeric migration prefixes.
- [x] SQL regression inventory: all 57 files in supabase/tests are registered exactly once in scripts/test-disposable-db.mjs.
- [x] Added SQL-level coverage for migrations 0137–0139: MFA recovery-code persistence/access rules, authenticated webhook-delivery identity constraints, and endpoint/project-scoped delivery lifecycle reconciliation.
- [x] Canonical disposable DB runner now applies the complete migration directory via supabase db reset --local, runs the complete SQL test list, execution-lease concurrency, and the isolated SQL-CI fixture suite.
- [x] GitHub Actions database-integration now invokes that canonical runner instead of maintaining a second hand-written subset of SQL tests.
- [x] Added a manual Docker Cloud migration verification workflow using the Docker Sandboxes SDK and Shell kit. It verifies Docker Engine/Compose, transfers only Supabase config, migrations, SQL tests and database test scripts; no application source or local env files, installs Supabase CLI v2.122.1 and PostgreSQL client tools, and executes the canonical disposable DB runner. Sandbox fallback expiry is one hour with delete-on-timeout.
- Changed files: the three new supabase/tests/0137_*, 0138_*, 0139_* SQL files; scripts/test-disposable-db.mjs; scripts/run-docker-cloud-migrations.mjs; scripts/test-sql-ci.sh; docs/DOCKER_CLOUD_MIGRATION_TESTING.md; .github/workflows/ci.yml; .github/workflows/docker-cloud-migrations.yml.
- Current evidence: GitHub source read-back succeeded and the migration-test inventory comparison found 57/57 SQL tests registered, with no missing, stale, or duplicate entries. Automatic CI run #2759 on checkpoint b5b859ab failed before any job step; quality, database-integration and runtime-integration all report runner_id 0, blank runner names and zero steps. This is a runner-allocation failure, not evidence that any test passed or failed. A non-billable local preflight mode is available to verify PAT authentication and list kits before any sandbox is created. The Windows PowerShell guide provides the masked-PAT steps and then a separate command for the paid test run. Alternatively, add repository Actions secrets DOCKER_ID and DOCKER_PAT (PAT scope sandbox:use) and manually dispatch the workflow. Compute is billed while the sandbox runs; both routes support small or medium size. The cloud upload has since been narrowed to migration/test assets only.
- No migration was applied to any hosted database. No SQL test, concurrency test, or runtime/browser gate is claimed as passed. Phase 1 remains open until the Docker Cloud execution and the separate application runtime checks produce real results.

## P2 continuation — queue operations workspace (2026-11-19)\n\n- [x] Added an operator-facing queue/worker health panel inside the existing Execution History workspace. It uses the existing organization-scoped `GET /api/v1/executions/queue-diagnostics` endpoint and existing paginated `GET /api/v1/executions/dead-letters` endpoint; no new queue, worker, API or persistence subsystem was introduced.\n- [x] UI shows exact pending/running/dead-letter totals, deferred jobs, stale heartbeat counts, republish pressure and dead-letter reason/timestamps. Bounded oldest-500 detail scans are explicitly labelled as sampled while exact counts remain exact.\n- [x] Diagnostics and dead-letter requests fail independently; a failure in one does not hide the other. Stale in-flight responses are ignored when the selected project changes or the component unmounts. Dead-letter rows open the existing execution detail workflow; no unsafe automatic retry was added.\n- Changed files: `src/components/executions/queue-operations-panel.tsx` (new), `src/components/executions/execution-history-page.tsx`, `src/__tests__/180-queue-operations-panel.test.ts` (new).\n- Commits: `d8475fc971ee1cde829918e7a01fb44703311b25`, `0a073f49f212d7cc78f7008829ccbffb7e206970`, `942eb7cfe752a212400a9307a9df99ea38b371cf`.\n- Verification: all three changed files were fetched back from `main` and source-level wiring checks passed. Six UI contract tests were authored; they have not been executed. No CI runner, build, browser, local/disposable database, hosted Supabase, migration, or deployment was run.\n- Remaining limitation: runtime and browser verification are still required. This is one P2 implementation slice, not completion of work packages 2.4/2.7 or the P2 phase.\n\n### P2 scheduling continuation — cron parser correctness and scan efficiency (2026-11-19)

- [x] Numeric-base step expressions now expand to the end of their field (`5/10` means 5, 15, 25, …), rather than matching only the literal base value.
- [x] Invalid slash syntax (`*/2/3`, `5/`) fails closed instead of being silently accepted or normalized.
- [x] When both day-of-month and day-of-week are restricted, matching follows standard cron OR semantics; wildcard cases retain the corresponding single-field behavior.
- [x] The timezone `Intl.DateTimeFormat` is created once per occurrence search and reused for every scanned minute, avoiding up to 525,600 formatter constructions in the 366-day search bound. It explicitly uses `hourCycle: 'h23'` so local midnight is represented as hour `00` and matches cron hour zero.
- Regression coverage added to `src/__tests__/166-schedule-policies.test.ts` for stepped values, hour rollover, malformed syntax, day-field OR semantics and single formatter allocation.
- Changed files: `src/services/cron.ts`, `src/__tests__/166-schedule-policies.test.ts`, `docs/PHASE_2_ADVANCED_AUTOMATION.md`.
- Commits: `38b90715`, `ae8542f2`, `9870125`, `d24fe508`, `9a2379fa`, `8695c34`, `26f7a060`.
- Verification: changed source and tests were read back from `main`; test execution, typecheck, lint, build and runtime scheduling verification remain pending. Existing pinned DST semantics (spring-forward skips nonexistent local times; fall-back can match both repeated wall-clock occurrences) were not changed.

## Canvas connector design — 2026-11-18

- [x] Replaced the generic Bezier canvas-wire styling with **LaylaFlow Flight Path** in the existing React Flow canvas. Rounded orthogonal lanes, indigo departure and teal arrival port identity, directional paper-plane marker, and shared drag-line geometry now use centralized connector tokens in `src/lib/connector-style.ts`.
- [x] Branch paths distinguish true (`#0d9488`) and false (`#e11d48`) source handles; failure state remains red, skipped paths remain subdued/dashed, active execution retains its moving plane markers, and existing connection payload inspection/insert/remove affordances are retained.
- [x] Main-flow output ports are indigo capsules; inputs are teal-edged rounded rectangles. AI/tool attachment ports and dashed violet attachment links remain visually distinct from execution flow.
- [x] The Claude-authored endpoint-moving and empty-canvas “pick next step” interactions from commit `5fba0050` were preserved as compatible interaction features. Its generic connector appearance is superseded by this LaylaFlow design; no saved workflow edge schema or engine was changed.
- [x] Added source-contract tests at `src/__tests__/162-canvas-flight-path-design.test.ts`.
- Changed files: `src/components/canvas/flow-edge.tsx`, `src/components/canvas/connection-line.tsx`, `src/components/canvas/custom-nodes.tsx`, `src/app/globals.css`, `src/lib/connector-style.ts`, and the connector design test.
- **Verification:** GitHub read-back/static source checks only. Bun tests, typecheck, lint, and browser visual/E2E checks have not run in this session. Treat as implemented, runtime verification pending.

## Phase sequencing rule

- Complete and verify Phase 1 before starting Phase 2.
- Complete Phase 2 before starting Phase 3.
- Complete Phase 3 before starting Phase 4.
- Complete Phase 4 before starting Phase 5.
- Do not mark a phase complete from code presence or static checks alone. Require the relevant UI, backend, persistence, authorization, failure/recovery, automated tests, and runtime/integration evidence.
- Continue committing implementation and documentation directly to `main`; no branches or pull requests.
- For every completed implementation job, add a dated Markdown record naming changed files, behavior, tests, results, and remaining limitations.

## Documentation reconciliation — 2026-11-17

- [x] Replaced the stale November 7 top-level phase snapshot with a repository-based checkpoint reflecting main through product-code commit `ada9b3ee35224312054ccaa01805aac249ce423e`.
- [x] Recorded the later Phase 2 implementation slices, Phase 3 additions/readiness gaps, and Phase 4/5 documentation-versus-status conflict without deleting historical implementation records.
- [x] Added a preservation inventory covering automation, AI/agents, cost accounting, enterprise/security, ecosystem, collaboration and UI capabilities already present.
- [x] Clarified that authored/focused tests and documented implementation are not equivalent to a current full CI/runtime pass.
- [x] Reaffirmed the owner's infrastructure constraint: local/disposable infrastructure only; no hosted LaylaFlow Supabase project, remote migration or deployment during Phases 1–5.
- Changed files: `docs/REMAINING_WORK_ALL_PHASES.md`, `docs/IMPLEMENTATION_STATUS.md`.
- Commits: `c21ace38d0769711b5c40e395e0c1286bfa699f6` (master register), `ed3ec1ca3518d1ab4a5230d0ba103e170145fceb` (implementation status).
- Verification: both Markdown files were fetched again from GitHub after the writes and the updated checkpoint/status text was confirmed. No application code, migrations, tests or infrastructure were changed or executed in this documentation-only update.

## Latest implementation record — 2026-11-07

### Phase 1 — Invoice identity hardening

- [x] CSV parser rejects control characters in provider invoice IDs and line-item IDs, preventing embedded newlines/tabs from creating ambiguous import identities.
- [x] Database import RPC independently rejects control characters in invoice IDs and line-item IDs; validation is enforced at both application and persistence boundaries.
- [x] Added parser regression cases for embedded newline/tab values and disposable PostgreSQL regression cases for the same database boundary.
- Changed files: `src/lib/ai-invoice-csv.ts`, `src/__tests__/46-ai-invoice-reconciliation.test.ts`, `supabase/migrations/0058_ai_invoice_billing_dimensions.sql`, `supabase/tests/0043_ai_provider_invoice_reconciliation.sql`.
- Commits: `3df90e7`, `73b87ef`, `4d2ff46`, `513835e`, `6b0ad1a`.
- Verification: changes committed; these newly added regression tests have not been executed in this continuation. No CI audit/run was performed. No hosted Supabase or remote migration was used.


- [x] Follow-up validation hardening: whitespace-only provider billing-dimension keys are rejected by both the CSV parser and database RPC; parser and disposable SQL regression cases added. Commits: `d02e47c`, `f36d6f2`, `035868b`, `67735fa`. Tests are authored but not executed in this continuation.

## Implementation record — 2026-11-17: schedule trigger node and schedule policies

### Baseline repair (precondition)

- [x] Repaired four regressions found on main while re-establishing the green baseline: the `d1fc83b` rename left four token-alias call sites in `src/services/ai-budget.ts` invoking a boolean (`suppliedCountersValid is not a function` on every provider usage extraction); the source-contract assertion in `44-ai-usage-attribution.test.ts` pinned the pre-`d37f426` `usageReported` expression; four CSV fixtures in `46-ai-invoice-reconciliation.test.ts` used escaped `\n` literals instead of real newlines so malformed-quoting branches never executed; `isWrite` in `src/services/node-executors/http.ts` was declared after its first use (TS2454/TS2448).
- Commit: `d587fb5`. Verification: `bun test` 2,564 pass / 0 fail, `bun run typecheck` clean, `bun run lint` 0 errors.

### Phase 2 — Schedule trigger node (canvas cron trigger)

- [x] New `schedule_trigger` node type wired end to end on top of the existing scheduling infrastructure (`workflow_schedules` table, `claim_due_schedules` worker loop, `/api/v1/schedules` REST API) — no second scheduler or engine was created.
- [x] Runtime: `scheduleTriggerExecutor` surfaces `triggerData { scheduleId, scheduledAt }` downstream, mirroring webhook/manual trigger behavior; registered in the executor registry.
- [x] Persistence bridge: new `src/services/schedule-trigger-sync.ts` provisions/updates the `workflow_schedules` row from node data at validate time on the persisting path only (draft definitions never mutate state); select-then-write keeps schedule ids stable across re-validations; invalid cron/timezone produce warnings that surface alongside DAG warnings without affecting `is_valid`; a missing node is a strict no-op so REST-managed schedules are never disabled.
- [x] Canvas: palette entry, NodeType union, definition schema enum, `TRIGGER_TYPES`, typed ports, next-node rules, nodeTypes record entry, cron preview (`Cron: ...` / `No cron set`), Clock icon, property-panel fields (cron with live 5-field validation, timezone, enabled toggle).
- Changed files: `src/lib/types.ts`, `src/lib/validations.ts`, `src/lib/canvas-graph.ts`, `src/lib/node-config.ts`, `src/lib/typed-ports.ts`, `src/lib/next-node-rules.ts`, `src/services/node-executors/triggers.ts`, `src/services/node-executor-registry.ts`, `src/services/schedule-trigger-sync.ts`, `src/app/api/v1/workflows/[id]/validate/route.ts`, `src/components/canvas/property-panel.tsx`, `src/components/canvas/custom-nodes.tsx`, `src/__tests__/165-schedule-trigger-node.test.ts`.
- Commits: `9ec7806`. Tests: 16 new (executor output, schema/graph/palette recognition, sync create/update/id-stability/invalid-inputs/disabled/REST-schedule-safety). `bun test` 2,580 pass / 0 fail; typecheck clean; lint 0 errors.

### Phase 2 — Schedule policies (missed-run + overlap, DST verification)

- [x] Explicit, configurable missed-run and overlap policies on `workflow_schedules` (migration `0109_schedule_policies.sql`): `missed_run_policy` (`run_latest` default — the pre-existing single catch-up run for a missed occurrence; `skip_next` — occurrences claimed more than the 120s grace window after their due time are discarded and the schedule advances) and `overlap_policy` (`allow` default — pre-existing overlapping behavior; `skip_if_running` — an occurrence is discarded while an active scheduled execution of the same workflow exists, using the engine's active status set pending/running/interrupted/waiting). Both skip paths advance `next_run_at` under the claim token and release the claim.
- [x] Claim RPC (recreated in `0109`) now returns both policy columns so worker decisions happen under the same claim/claim-token fencing; the `0031` claim logic (`schedule_claimed_for` coalescing, `for update skip locked`, 5-minute claim recovery) is unchanged.
- [x] Worker (`runDueSchedules`): missed-run skip ordered after the workflow validity guard and before the plan-limit check; overlap skip ordered after the plan-limit check and before `startExecution`; defaults preserve pre-existing behavior exactly.
- [x] REST API: `CreateScheduleSchema`/`UpdateScheduleSchema` accept optional `missedRunPolicy`/`overlapPolicy` (zod enums; unknown values rejected); POST/PATCH map them to snake_case columns explicitly (no spread) and return the columns; omitted values never overwrite existing rows.
- [x] Canvas schedule-trigger node supports node-level policies (`missedRunPolicy`/`overlapPolicy` selects in the property panel) synced through the same validation: valid values written, invalid values warn and fall back to the row's existing policy.
- [x] DST verification of the existing timezone-aware cron parser (pinned as tests, no behavior change): a nonexistent local time on spring-forward day resolves to the next day's occurrence; an ambiguous fall-back local time resolves to its earliest instant; a recurring ambiguous local time fires on both wall-clock occurrences (documented semantics — any change is a deliberate decision).
- Changed files: `supabase/migrations/0109_schedule_policies.sql`, `src/services/execution-worker.ts`, `src/lib/validations.ts`, `src/app/api/v1/schedules/route.ts`, `src/app/api/v1/schedules/[id]/route.ts`, `src/services/schedule-trigger-sync.ts`, `src/components/canvas/property-panel.tsx`, `src/__tests__/166-schedule-policies.test.ts`.
- Verification: 20 new tests. `bun test` 2,600 pass / 0 fail; `bun run typecheck` clean; `bun run lint` 0 errors. Migration committed but not applied to any hosted database (none exists by owner instruction; disposable-database SQL regression tests for the 0109 columns remain open work alongside the existing disposable-DB schedule tests).
- Remaining limitations: overlap detection inspects executions at claim time only (a run started between the check and `startExecution` is still gated by the unique `schedule_run_key` per occurrence, not by the overlap policy); `skip_if_running` discards the occurrence rather than queueing it; fall-back double-fire semantics are pinned, not changed.

## Implementation record — 2026-11-17: per-organization concurrency ceilings and poison-job dead-lettering

### Phase 2 — Queue and worker reliability (work package 2.4)

- [x] Per-organization concurrency ceilings enforced at claim time on the existing lease machinery (migration `0110_execution_queue_fairness.sql`): `claim_execution` gains an optional `p_max_org_running` parameter (default null, so every existing three-argument call site keeps its exact behavior; the superseded three-argument identity is dropped and re-granted to `service_role`). For a fresh claim of a pending row the RPC counts the organization's running executions under a per-organization `pg_advisory_xact_lock` and declines (returns null) at the ceiling, leaving the row pending. Stale-lease recovery is never ceiling-blocked. `null` = unlimited (enterprise default).
- [x] Backpressure semantics without a second queue: a ceiling-declined claim leaves the row pending and the worker's existing pending-recovery loop republishes it oldest-first (FIFO fairness by `created_at`) on the 60s cadence. The declined worker records a `queue_deferred_at` marker (guarded to still-pending rows) so waiting for capacity is distinguishable from failing.
- [x] Poison-job handling with bounded retries: the recovery loop counts failed republish cycles in a durable `queue_republish_count` column (optimistic-guarded so overlapping scans converge instead of double-counting) and terminally dead-letters a pending row past the limit (default 120 cycles ≈ 2h+, `EXECUTION_QUEUE_REPUBLISH_LIMIT` override): status failed, plaintext `dead_letter_reason = 'queue_republish_limit'`, sealed `QUEUE_REPUBLISH_LIMIT` error message, lease cleared. Failed scans and failed requeue calls are never counted, so transient database/queue outages alone cannot dead-letter anything; recently deferred (backpressured) rows are republished without counting, so ceiling saturation can never dead-letter a waiting execution.
- [x] Overlapping recovery scans are guarded (`pendingRecoveryInFlight`), mirroring the existing AI-budget sweep guard.
- [x] Dead-letter visibility: new org-scoped `GET /api/v1/executions/dead-letters` (pagination, reason-filtered, ordered by termination time; exposes reason code, republish count, deferral timestamp and the redacted sealed error — no trigger payloads, no secrets).
- [x] Ceiling resolution (`src/services/execution-queue-fairness.ts`): per-plan map (free 3, pro 25, enterprise null) on top of the existing effective-plan logic, optional platform-wide `EXECUTION_ORG_MAX_RUNNING` override (invalid values ignored, never clamp the platform shut), short-TTL in-memory project→org and org→ceiling caches (10k entry cap), fail-open on every lookup failure so plan-data problems never block executions.
- [x] Disposable-database SQL regression suite authored and wired (`supabase/tests/0101_execution_queue_fairness.sql`): structural checks (columns/defaults/signature/advisory-lock/pending-only/grants/dropped identity) and functional checks (fresh claim below ceiling succeeds, at ceiling declines and stays pending, stale-lease recovery unblocked at the ceiling, legacy three-argument form unchanged). Migration committed but not applied to any hosted database (none exists by owner instruction); SQL runtime execution remains open work alongside the other disposable-DB gates.
- Changed files: `supabase/migrations/0110_execution_queue_fairness.sql`, `supabase/tests/0101_execution_queue_fairness.sql`, `src/services/execution-queue-fairness.ts` (new), `src/services/execution-worker.ts` (ceiling wiring in the claim path, deferral marker on declined claims, bounded republish + dead-letter branch + scan guard in `recoverPendingExecutions`), `src/app/api/v1/executions/dead-letters/route.ts` (new), `src/__tests__/167-execution-queue-fairness.test.ts` (new).
- Verification: 37 new tests (ceiling resolution incl. lapsed-plan fallback and override handling, cache behavior, deferral marker guards, optimistic republish counting, dead-letter terminal state with sealed reason, worker claim/recovery source contracts, migration contract, route contract). `bun test` 2,637 pass / 0 fail; `bun run typecheck` clean; `bun run lint` 0 errors (9 pre-existing load-test warnings).
- Remaining limitations: the ceiling counts `running` rows only — queued (pending) depth is not limited and a large backlog waits in FIFO order rather than being rejected; the stale-running recovery path (lease reclaim with `recovery-` job ids) remains unbounded by design because reconcile/fail-closed paths own its terminal states; dead-lettered runs are retriable only through the explicit replay endpoints (no UI surface in this slice); per-organization fairness inside the recovery batch is FIFO-global (org ceilings bound monopolization but the batch is not weighted per org).


## Implementation record — 2026-11-17: queue and worker operational diagnostics

### Phase 2 — Queue and worker reliability (work package 2.4)

- [x] Actionable operational diagnostics without secrets or payloads: new read-only, org-scoped `GET /api/v1/executions/queue-diagnostics` returns an aggregate snapshot over existing executions columns — exact status counts (pending/running/waiting/completed/failed/timeout/cancelled plus an `other` bucket for unknown values), pending backlog pressure (exact total, oldest pending age, ceiling-deferral markers, max republish count, rows approaching dead-letter at ≥ half the configured republish limit), running heartbeat freshness (fresh vs. rows the recovery loop would reclaim, mirroring the worker's `worker_heartbeat_at.is.null,lt.<cutoff>` reclaim rule with the shared 120s threshold), and dead-letter totals by reason code (exact counts for known codes plus an `other` bucket). Counts, codes and timestamps only: no trigger payloads, no error contents, no secrets, no row listing.
- [x] Bounded, scale-safe reads: exact totals come from PostgREST exact-count queries (`head: true`), correct at any scale; per-row statistics come from bounded oldest-first scans (`range(0, 499)`). When the exact total exceeds the scan bound the snapshot flags `sampled: true` so operators know those figures cover the oldest slice. Optional `?project_id=` narrows the snapshot to one project after the organization scope check; an out-of-scope project is rejected.
- [x] Fail-loud semantics: any query failure (including a synchronously throwing client) is logged and rethrown as a plain Error for a 500 — a diagnostics endpoint must never silently report zeros during a database outage. An empty project scope short-circuits to a zeroed snapshot without touching the database.
- [x] Strictly additive: `src/services/queue-diagnostics.ts` (new read-only service beside the queue-fairness module), `src/app/api/v1/executions/queue-diagnostics/route.ts` (new), a minimal pure addition to the test fake (`src/__tests__/supabase-mock.ts` gains `.not(field, op, value)` for `is`/`neq`, failing closed on any other operator), and test `168-queue-diagnostics.test.ts` (new). No existing service, route, migration or function signature changed; the worker, engine, queue manager and lease RPC contract are untouched.
- [x] Hygiene carried through from the previous slice's record: the authored-but-unwired `supabase/tests/0101_execution_queue_fairness.sql` is now actually wired into both disposable-database harnesses (`.github/workflows/ci.yml` psql list and `scripts/test-disposable-db.mjs` `sqlTests`), and test 168 pins that wiring so it cannot silently regress. The SQL suite still has not been executed against a disposable database in this session (no local Supabase available here); runtime execution remains open work alongside the other disposable-DB gates.
- Changed files: `src/services/queue-diagnostics.ts` (new), `src/app/api/v1/executions/queue-diagnostics/route.ts` (new), `src/__tests__/168-queue-diagnostics.test.ts` (new), `src/__tests__/supabase-mock.ts` (pure addition: minimal `.not()`), `.github/workflows/ci.yml` (one psql line), `scripts/test-disposable-db.mjs` (one array entry).
- Verification: 19 new tests (snapshot aggregation incl. status counts with unknown-status bucket, project scoping, backlog/deferral/republish pressure, sampling flag at and beyond the scan bound, heartbeat freshness incl. the missing-heartbeat-is-stale rule, dead-letter reason breakdown with unknown-reason bucket, fail-loud rejection; service source contracts — read-only, no payload or sealed-error access, shared reason constant, stale threshold mirrored and pinned against the worker source, bounded scans; route source contract — org-scoped, optional project narrowing, no direct database access; CI wiring contract). `bun test` 2,656 pass / 0 fail; `bun run typecheck` clean; `bun run lint` 0 errors (9 pre-existing load-test warnings).
- Remaining limitations: the diagnostics endpoint is read-only and has no UI surface yet; per-row statistics are sampled (flagged) beyond 500 pending/running rows; the dead-letter `other` bucket reports the existence of unknown reason codes as a count only, by design, until a slice defines them; queue-depth metrics come from the executions table, not from Redis/BullMQ internals, so transient BullMQ-side backlog (jobs enqueued but not yet claimed) is not represented.


## Implementation record — 2026-11-18: stable connector error taxonomy and provider rate-limit normalization

### Phase 2 — Integration lifecycle (work package 2.6)

- [x] Test-suite isolation repair first (prerequisite, own commit `ba4b02b`): the delegation evals (test 87) failed with "Hostname could not resolved" whenever they ran after 59/70/163-git-sync, because bun keeps the FIRST `node:dns/promises` registration for dynamically imported modules and those files' ENOTFOUND-for-everything fallbacks stuck for the whole process; later `mockProviderDns()` registrations could not repair the lookup. Those three mocks now delegate unmapped hostnames to the real resolver (the existing provider-test-dns.ts pattern; their pinned hosts and assertions unchanged, genuinely unresolvable reserved names still surface as "could not be resolved"), and test 87 registers the provider DNS mock itself so the eval file is deterministic even when it runs first. Full suite 2,705 pass / 0 fail at that commit.
- [x] Stable connector error-code taxonomy (`src/services/connectors/provider-error.ts`, new): `classifyProviderStatus` maps provider HTTP statuses onto fixed operator-facing codes — `PROVIDER_RATE_LIMITED` (429), `PROVIDER_TIMEOUT` (408), `PROVIDER_UNAVAILABLE` (502/503/504) are retryable; 500 and every other 5xx is `PROVIDER_SERVER_ERROR` and NOT retryable (fail-closed: a 500 on a write may have applied the change, consistent with the HTTP-write ambiguity work); 401/403 auth, 404 not-found, 409 conflict, 413 payload-too-large, 422 invalid-request, other 4xx client-error are classified and never retryable. Success ranges return null (connectors handle them in-band).
- [x] `Retry-After` parsing (`parseRetryAfterHeader`): seconds and HTTP-date forms, never negative, capped at ten minutes (`MAX_RETRY_AFTER_MS`), null for absent/unparseable values; numeric junk that a permissive `Date.parse` might accept is rejected by requiring letters in the date form. Exported for per-connector adoption; connector responses do not transport headers yet, so the registry path classifies without it (documented limitation below).
- [x] Response enrichment at the single connector choke point: `normalizeProviderResponse` fills the stable code and retryability into the uniform connector failure template (`'<Name> API error <status>'`, emitted by 15 of the 17 connector modules) inside the `executeOperation` breaker callback in `connectors/registry.ts` — one documented insertion. Connector-set `code`s (Stripe typed errors, `CIRCUIT_OPEN`) win outright and pass through untouched; an explicitly set `retryable` flag (Stripe's own 429 handling) is never downgraded; `data` is never modified; unrecognized messages and successes pass through unchanged. `slack-extra` and `s3` use their own error wording and pass through unenriched for now.
- [x] Behavior change, deliberate: 429/408/502/503/504 outcomes are now retryable at the connector layer, which throws `RetryableConnectorError` inside the breaker and makes sustained rate limits count toward and open the operation's circuit breaker instead of passing through as terminal failures (previously only Stripe's ad-hoc flag did this). Node-level write safety is unchanged: `safe-node-retry` still only retries proven-safe reads, and the engine's write ambiguity fail-closed rules are untouched.
- Changed files: `src/services/connectors/provider-error.ts` (new), `src/services/connectors/registry.ts` (one documented insertion at the breaker callback), `src/__tests__/169-provider-error-normalization.test.ts` (new); test-isolation commit `ba4b02b`: `src/__tests__/59-url-safety-dns.test.ts`, `src/__tests__/70-gemini-provider.test.ts`, `src/__tests__/163-git-sync.test.ts`, `src/__tests__/87-agent-delegation.test.ts`.
- Verification: 21 new tests (Retry-After forms and bounds; full taxonomy with retryability verdicts and stable code strings; enrichment rules incl. precedence of connector-set code/flag, data preservation, pass-through of unrecognized messages and successes; registry wiring source contract incl. the seam pin that fails if a connector renames the failure template). `bun test` 2,726 pass / 0 fail; `bun run typecheck` clean; `bun run lint` 0 errors (9 pre-existing load-test warnings).
- Remaining limitations: connector responses do not transport the raw status or headers, so the registry path classifies from the uniform failure template only — per-connector adoption of `classifyProviderStatus`/`parseRetryAfterHeader` (surfacing real Retry-After waits and connector-specific codes) is follow-up work; `slack-extra` and `s3` error wording is not enriched yet; no UI surface for the new codes in this slice; shared connector pagination helper and OAuth provider revocation remain open 2.6 items.


## Implementation record — 2026-11-18: versioned snippet contracts with compatibility gating

### Phase 2 — Reusable workflow components (work package 2.5)

- [x] Snippets (the existing reusable-component abstraction, extended rather than a second catalog) gain a versioned contract on the existing `workflow_snippets` table (migration `0111_snippet_versioning.sql`): `content_version integer not null default 1` counts content revisions (1 when created; incremented only when nodes/edges are replaced; metadata-only edits never bump it) and doubles as the optimistic-concurrency token; `node_types text[]` stores the canonical sorted-distinct step-type summary maintained by the API on every content write, with a one-time backfill from the stored payload for pre-migration rows, a range constraint (1..100000) and a cardinality bound (≤100, matching the snippet size limit), plus a GIN index so "which saved snippets use a discontinued step type" is a direct indexed query without re-parsing jsonb. Row level security and grants untouched.
- [x] New `PATCH /api/v1/snippets/{id}` — the first update path for what was previously an immutable row. Content replacement requires nodes and edges together as one unit (omitting edges would silently drop every connection — rejected); the payload is re-scrubbed through the same `sanitizeSnippetNodes` path as creation, step-id uniqueness and edge filtering re-applied, `node_count`/`node_types` recomputed, and `content_version` bumped under an optimistic guard (`.eq('content_version', <read revision>)`): two concurrent updates cannot silently overwrite each other or skip a revision — a stale write matches no rows and returns a clear reload message (PGRST116 mapped distinctly from real failures). Permission mirrors DELETE (author or owner/admin), rate limiting mirrors POST (fail closed), name-collision (23505) handled, organization scope on every query.
- [x] Compatibility rule for missing/deprecated components (pure, shared): `computeSnippetNodeTypes` (canonical summary) and `findUnknownSnippetNodeTypes` — a type is usable iff `getNodeTypeConfig` knows it (one registry covering palette categories, hidden legacy types and sub-nodes). `WorkflowNodeSchema`'s zod enum already hard-rejects truly unknown strings at the API; the compat rule governs the read side: the snippets panel warns at insert time when a stored payload contains types this build does not know (a saved snippet can outlive a step type) and fails a save early with a clear message when selected canvas steps carry unknown types (instead of the API's cryptic enum error).
- [x] Registry invariant pinned by test: every type in the `WorkflowNodeSchema` enum has a node-config entry, so the API can never accept a snippet that inserts unrenderable steps (the reverse direction is not required — `data_store` is configured but not yet in the workflow enum, a pre-existing palette/enum gap recorded here, not introduced or changed by this slice).
- [x] Panel affordances only where behavior is implemented and tested: version badge (`v2 · 3 steps · …`) on saved snippets, save-time and insert-time compatibility warnings. No update UI in this slice — the PATCH contract is API-first and panel-independent; an "edit snippet" surface is follow-up work.
- [x] Disposable-database SQL regression suite authored and wired (`supabase/tests/0102_snippet_versioning.sql` in both `.github/workflows/ci.yml` and `scripts/test-disposable-db.mjs`): structural checks (columns/defaults, both constraints, GIN index, RLS still enabled) and functional checks (fresh rows start at revision 1 with round-tripping type summary, version floor enforced, cardinality bound enforced, optimistic-guard update applies exactly once and a stale-revision write touches nothing). Migration committed but not applied to any hosted database (none exists by owner instruction); SQL runtime execution remains open alongside the other disposable-DB gates.
- Changed files: `supabase/migrations/0111_snippet_versioning.sql` (new), `supabase/tests/0102_snippet_versioning.sql` (new), `src/lib/snippets.ts` (pure additions: `computeSnippetNodeTypes`, `findUnknownSnippetNodeTypes`, optional summary fields on `SnippetSummary`), `src/app/api/v1/snippets/route.ts` (POST stamps `content_version: 1` + canonical types; summary selects expose the new columns), `src/app/api/v1/snippets/[id]/route.ts` (PATCH added; GET select extended), `src/components/canvas/snippets-panel.tsx` (version badge, save/insert compatibility warnings), `.github/workflows/ci.yml` + `scripts/test-disposable-db.mjs` (one line each), `src/app/api/v1/docs/openapi.generated.json` (regenerated: PATCH route added, 135 paths / 197 operations), `src/__tests__/170-snippet-version-contracts.test.ts` (new).
- Verification: 17 new tests (canonical summary incl. sub-node/legacy/blank-type handling; unknown-type reporting without input mutation; the enum↔registry invariant; POST stamping order and stamp values; PATCH pair-refinement, re-scrub-before-write ordering, revision bump and fencing guard, metadata-only no-bump, PGRST116 reload semantics, rate limit and author-or-admin rule, org scope across every query; migration contract incl. RLS untouched; CI + harness wiring; panel affordances). `bun test` 2,743 pass / 0 fail; `bun run typecheck` clean; `bun run lint` 0 errors (9 pre-existing load-test warnings).
- Remaining limitations: the version is a revision counter, not full history — replaced content overwrites the row (prior payloads are recoverable only from Git Sync/audit paths; a versions table is follow-up work if history is ever required); no update UI yet (PATCH is API-first); insert-time compatibility warnings do not block insertion (mirrors the existing outside-references warning pattern — steps are copied so the user can delete the broken ones); `data_store` remains configured-but-not-in-enum (pre-existing; saving a data-store step as a snippet would fail the API enum check with a generic message).


## Implementation record — 2026-11-18: raw provider status and Retry-After transport through every connector

### Phase 2 — Integration lifecycle (work package 2.6, taxonomy follow-up)

- [x] Closes the classification gap left by the 169 slice: the registry could only classify failures whose message matched the uniform `'<Name> API error <status>'` template, so provider-specific messages (`GitHub: Not Found`, `Zendesk: RecordNotFound`, sign-in failures) passed through with no stable code, and five modules carried an ad-hoc `retryable: response.status === 429 || response.status >= 500` flag that made a 500 retryable — unsafe by the platform's own fail-closed rule (a 500 on a write may have applied the change).
- [x] `ConnectorResponse` gains optional `status` (raw provider HTTP status) and `retryAfterMs` (bounded, already-parsed Retry-After wait); new pure helper `providerStatusFields(status, retryAfterHeader)` in `provider-error.ts` builds the fields modules spread into failure responses (no field at all when no header was sent, so a response never claims a wait it was not given). `normalizeProviderResponse` now prefers the transported status over the message-template regex; connector-set codes still win outright; a 200 status (Slack in-band `ok:false`) passes through untouched; the message template remains the fallback.
- [x] All 17 connector modules transport the raw status at their 46 provider-failure sites, including the Retry-After header where the response exists (S3's XML API paths transport status only). Slack's in-band `ok:false` branches now carry the HTTP status, so a genuine Slack 429 rate limit (HTTP 429 + `Retry-After`, body `{ok:false, error:'rate_limited'}`) classifies as `PROVIDER_RATE_LIMITED`, feeds the operation's circuit breaker, and surfaces its bounded wait — while normal in-band errors on 200 remain unclassified permanent config errors.
- [x] Deliberate behavior change, fail-closed alignment: the ad-hoc 500-retryable flags in helpscout, zendesk, freshdesk, sendgrid and stripe are removed — the taxonomy owns retryability (429/408/502/503/504 retryable, 500 terminal). Stripe's typed-error 429 handling stays (`retryable: response.status === 429` beside its connector code); gmail-extra keeps `GMAIL_API_ERROR` but its 429s are now retryable like every other module; partial-write orchestrations (helpscout "note added but status failed", freshdesk "comment added but tags failed") keep explicit `retryable: false`. Stale node-executor tests (151/152/153) updated to pin the new contract: plain message + transported status at module level, retryability verified through `executeOperation` — the production choke point.
- [x] The integration-manager AI-tool path passes `status`/`retryAfterMs` through beside code/retryable so operator surfaces downstream can show the real provider status and requested wait.
- Changed files: `src/services/connectors/types.ts` (two optional fields), `src/services/connectors/provider-error.ts` (`providerStatusFields`, transported-status preference), all 17 connector modules (`airtable`, `freshdesk`, `github`, `gmail-extra`, `google-calendar`, `google-sheets`, `helpscout`, `hubspot`, `notion`, `openai-extra`, `s3`, `salesforce`, `sendgrid`, `slack-extra`, `stripe`, `twilio`, `zendesk`), `src/services/integration-manager.ts` (passthrough), `src/__tests__/171-provider-status-transport.test.ts` (new), stale-assertion updates in `src/__tests__/151-zendesk-node.test.ts`, `src/__tests__/152-freshdesk-node.test.ts`, `src/__tests__/153-helpscout-node.test.ts`.
- Verification: 11 new tests (Retry-After transport incl. the no-claim rule; transported-status classification of provider-specific messages; 500 stays terminal; Slack 200 pass-through; connector-code precedence; template fallback; per-module site-count contracts; a new-module invariant that forces adoption; unsafe-flag removal pins; type/passthrough contracts) plus the three updated connector tests. Commit `a399c54`. `bun test` 2,754 pass / 0 fail; `bun run typecheck` clean; `bun run lint` 0 errors (9 pre-existing load-test warnings).
- Remaining limitations: `retryAfterMs` is informational — no retry scheduler consumes it yet (safe-node-retry and the breaker count retries but do not honor the provider's requested wait; honoring it is follow-up work); per-operation pagination remains per-module; OAuth provider revocation remains an open 2.6 item.


## Implementation record — 2026-11-18: data_store steps can be saved (palette/enum mismatch repaired)

### Phase 2 — Reusable workflow components (work package 2.5, follow-up to the snippet slice)

- [x] User-facing bug found by the slice-170 registry invariant: the Data Store step was fully wired (palette entry, canvas renderer `custom-nodes.tsx`, property panel fields, registered executor `data-store-node.ts`, runtime support 'executor') but missing from the `WorkflowNodeSchema` zod enum — building the step on the canvas worked, and saving the workflow (or a snippet containing it) failed validation with a generic enum message every time. The step could never be persisted.
- [x] Repair: `data_store` added to the enum. Nothing else changed — the executor, service and UI wiring already existed; only the persistence gate was blocking.
- [x] The component registry contract in test 170 is now bidirectional and pins the repaired state: every enum type must have a node-config entry (the API can never accept a step no canvas can render) AND every configured component type must be accepted by the schema (the palette can never expose a step the API refuses to save), with an explicit `data_store` regression assertion.
- Changed files: `src/lib/validations.ts` (one enum entry), `src/__tests__/170-snippet-version-contracts.test.ts` (invariant flipped to bidirectional + regression pin).
- Verification: `bun test` 2,755 pass / 0 fail; `bun run typecheck` clean; `bun run lint` 0 errors (9 pre-existing load-test warnings). Commit `82d7c89`.


## Implementation record — 2026-11-18: bounded pagination inputs for connector list operations

### Phase 2 — Integration lifecycle (work package 2.6, pagination hardening)

- [x] Audit finding: list operations passed caller-supplied sizes to providers raw (`String(Number(limit))`) — out-of-range, negative, float or junk values reached the wire, where providers reject them confusingly or silently reinterpret them. All eight size-taking list operations now clamp through one shared pure module (`src/services/connectors/pagination.ts`: `clampPageSize` per-provider bounds with the operation's existing default as junk fallback, `clampPage` integer >= 1, `clampMaxRecords` bounded at 10k) — GitHub per_page (max 100) and page, Notion page_size (max 100), Stripe limit (max 100), HubSpot limit (max 100), Slack conversations.list limit (max 200), Twilio PageSize (max 100, chosen tighter than the documented ceiling on purpose), Gmail maxResults (max 500), Airtable maxRecords (10k cap; S3's list_objects already had an inline clamp and is pinned). No list operation loops provider pages internally — the single-page contract (one page plus the provider's next cursor; the workflow decides whether to follow it) is preserved and now pinned by test.
- [x] Cursor exposure repaired where the provider's cursor was being dropped: Slack `conversations.list` now returns `hasMore`/`nextCursor` from `response_metadata.next_cursor` (previously discarded, so workflow callers could never paginate past the first page), and HubSpot `list_deals` additionally returns `nextCursor` beside its existing `hasMore`. GitHub is page-number based (caller increments), Notion/Stripe/Gmail/Airtable already surfaced their cursors.
- Changed files: `src/services/connectors/pagination.ts` (new, pure), adoption in `github.ts`, `notion.ts`, `stripe.ts`, `hubspot.ts`, `slack-extra.ts`, `twilio.ts`, `gmail-extra.ts`, `airtable.ts`, `src/__tests__/172-bounded-pagination.test.ts` (new), one exclusion added in `src/__tests__/171-provider-status-transport.test.ts` (the new helper module is not a connector).
- Verification: 7 new tests (clamp bounds/junk-fallback/truncation, page clamping, record-cap bounding; per-module clamp contracts with exact expressions; no-internal-loop single-page pin; s3 inline clamp pin; cursor exposure pins). Commit on top of `82d7c89`. `bun test` 2,762 pass / 0 fail; `bun run typecheck` clean; `bun run lint` 0 errors (9 pre-existing load-test warnings).
- Remaining limitations: Twilio drops its paging object (page-number follow-up is possible); GitHub exposes page numbers only by convention (no Link-header parsing); a workflow-driven auto-pagination "collect up to N" helper was deliberately not built — it would change list semantics; honoring the provider's Retry-After wait in retries remains open.

## Implementation record — 2026-11-18: durable delays — wait states and resume tokens that survive worker restarts

### Phase 2 — Orchestration semantics (work package 2.2)

- [x] Audit gap closed: the delay step slept in-process (bounded at five minutes) while holding its worker lease — a worker restart re-slept the whole delay and the wait was invisible to recovery. Delays longer than 60 seconds (`DURABLE_DELAY_THRESHOLD_SECONDS`) now pause the execution transactionally instead: `pause_execution_for_wait` (migration `0112_durable_delays.sql`) mirrors the approval pause's guards (service_role, running status, current_node_id, lease fencing, organization scope) and persists `status='waiting'`, `wait_kind='delay'`, `resume_at`, a fresh `resume_token`, a waiting `node_executions` checkpoint row for the delay step, and releases the lease. Delays up to the threshold keep sleeping in-process exactly as before; durable waits are bounded at 24 hours (`DURABLE_DELAY_MAX_SECONDS`).
- [x] Resume path: the worker runs a bounded sweep (`resumeDueDelayWaits`, 30s cadence, batch 25) through `resume_due_delay_waits` — a transactional, skip-locked RPC that resumes only due waits, completes the wait checkpoint row with its recorded output (`delayedAt` = the resume instant), merges the context exactly like a normal node completion (node-id-keyed and root merge, protected `triggerData`/`__laylaflow_*` keys re-pinned, 4 MiB guard), clears the wait fields and flips the execution to 'pending'. The sweep then republishes each resumed run through the standard queue pipeline with a deterministic per-(execution, wait) job id and the existing dedup guards — checkpoint replay skips the slept delay like any other completed step. A waiting delay that lost its checkpoint row fails loudly (`WAIT_CHECKPOINT_MISSING`) instead of looping; the sweep is idempotent.
- [x] Human approvals keep their own 0032 pause/resume path untouched; they do not use `wait_kind`/`resume_at`. Cancellation of waiting executions, the engine's active-status sets and the queue-diagnostics waiting bucket already cover the new state without changes.
- Changed files: `supabase/migrations/0112_durable_delays.sql` (new), `supabase/tests/0103_durable_delays.sql` (new, wired into both disposable-database harnesses), `src/services/execution-engine.ts` (constants + delay interception before node dispatch, after the approval pause), `src/services/execution-worker.ts` (sweep + timer wiring), `src/__tests__/173-durable-delays.test.ts` (new).
- Verification: 6 new tests (threshold/max boundary pins; migration contract incl. fencing, skip-locked bound, grants; resume-RPC context-merge mirror and loud-failure branch; harness wiring; engine interception ordering — after approval, before begin_node_execution, mid-loop return; worker sweep and timer contracts) plus the functional SQL suite (lease-fenced pause, waiting checkpoint row, due-only resume with protected context keys, idempotent sweep). `bun test` 2,768 pass / 0 fail; `bun run typecheck` clean; `bun run lint` 0 errors (9 pre-existing load-test warnings). Migration committed but not applied to any hosted database (none exists by owner instruction).
- Remaining limitations: the 30s sweep cadence bounds resume latency (a due wait resumes within ~30s, not at the exact second); delays between 60s and their previous 300s cap still sleep in-process only when below the threshold — the threshold, not the old cap, decides; human_approval expiry and its own resume path are unchanged; the queue-diagnostics snapshot counts waiting rows but does not yet break them down by wait_kind.

## Current remaining-work snapshot — repository reconciled 2026-11-17

| Phase | Current status | Evidence-based interpretation |
|---|---|---|
| Phase 1 — Production foundation and core automation engine | **In progress; exit gate open** | Extensive implementation and local test harnesses exist. The full current disposable-database, authenticated runtime/browser, worker-recovery, AI-budget and invoice-reconciliation gates have not been demonstrated passing together on the current release candidate. |
| Phase 2 — Advanced automation expansion | **Implementation active at owner direction; formal phase gate not closed** | Existing scheduling, durable waits, queue fairness/backpressure/dead-lettering, connector normalization and snippet versioning are present. The queue/worker health and dead-letter APIs now have an Execution History UI surface. Remaining orchestration, schedule, connector lifecycle, UI and runtime evidence gaps remain. Phase 1 certification is still open; no phase acceptance is claimed. |
| Phase 3 — Advanced AI expansion | **In progress; owner-directed out of sequence** | The phase document records slices 1–52 as implemented/tested locally; slices 53–55 add atomic proposal revocation, adversarial broker/RAG coverage, and verified model capabilities with enforced per-task budgets; the new tests are authored but not executed. Remaining delegation, memory, provider-timeout billing, real-model red-team and real-provider/real-database evidence gaps remain. New AI Tool sub-nodes and governed docs assistant work landed on 2026-11-17. |
| Phase 4 — Enterprise expansion | **Implementation documented complete; verification/status reconciliation required** | `PHASE_4_ENTERPRISE.md` claims all seven work packages plus billing, SSO, encryption, audit and observability additions complete. The older implementation-status table incorrectly says not started. Reconcile every claim against current code, migrations, tests and runtime evidence before treating the phase as accepted. |
| Phase 5 — Ecosystem expansion | **Implementation documented complete; verification/status reconciliation required** | `PHASE_5_ECOSYSTEM.md` claims marketplace, SDK, publisher security and supply-chain work complete. Later changes include a marketplace install-count migration/function fix. Reconcile package lifecycle, migrations, tests and runtime evidence before acceptance. |

### Current main checkpoint — 2026-11-17

- **Repository:** `jyinka66/laylaflow`
- **Branch:** `main`
- **Latest inspected commit:** `ada9b3ee35224312054ccaa01805aac249ce423e` — “Canvas: Tool sub-nodes let an AI step read from connected apps, writes only as proposals” (2026-11-17 12:30 UTC).
- **Previous recent implementation window:** November 16–17 includes sandboxed QuickJS execution, Git Sync environment promotion, error workflows/replay-from-step/data stores, architecture/security hardening, Flutterwave and M-Pesa billing rails, audit-chain concurrency and verification, AI Chat review flow, docs-assistant budget enforcement, Workflow Doctor rate-limit warnings, and AI connected-app Tool sub-nodes.
- **Important removals/corrections preserved:** the unused second data-pinning implementation was removed in favor of the existing node-test pinning mechanism; unused workflow-parameter code was removed because it was not wired into product behavior. Do not reintroduce either as a parallel subsystem without a verified product requirement.
- **Latest commit CI evidence:** no status checks were returned for the inspected latest commit. This is not a pass. The latest clearly documented full quality + disposable-database CI pass in the runbook remains CI run #120 on 2026-11-05; its production smoke and authenticated hosted E2E were skipped. The 2026-11-17 commits include focused tests, but no fresh full-suite/current-commit result has been established by this checkpoint.
- **Migration state:** later migration files, including 0106 and 0107, are committed but have not been applied to a LaylaFlow hosted database. No hosted LaylaFlow Supabase project exists yet, by owner instruction.
- **Infrastructure rule:** use local/disposable Supabase, PostgreSQL, Redis, local providers and generated test credentials only during Phases 1–5. Do not create/connect a hosted LaylaFlow Supabase project, deploy, or apply remote migrations before all five development phases are accepted and the owner creates the project.

### Expanded implementation inventory to preserve

This is a mapping of existing work, not a new feature specification and not proof of production readiness.

- **Core automation and execution:** visual workflow canvas; triggers; durable queue/worker; execution leases/checkpoints; replay and step inspection; nested sub-workflows; cancellation/recovery; branch and skipped-step state; error workflows; replay-from-step; data stores; workflow parameters were attempted but the unused implementation was removed; sandboxed JavaScript via QuickJS; Git Sync environment promotion.
- **AI and agent platform:** AI agents and governed tool broker; approval proposals; model policy and budget controls; RAG/knowledge ingestion; agent memory; delegation; AI Chat draft/review flow; Chat Model, Memory and connected-app Tool sub-nodes; docs assistant with signed-in organization-budget enforcement; Workflow Doctor diagnostics.
- **AI financial controls:** versioned standard-rate catalog and organization pricing profiles; micro-USD accounting; provider request attribution; provider usage settlement; invoice import/reconciliation paths; OpenAI and Anthropic export mappings; discounts, credits, refunds and adjustments. Estimates remain distinct from invoice-confirmed actual cost; real sanitized provider invoice reconciliation and complete end-to-end agent request-to-invoice proof remain open.
- **Enterprise and security:** organization roles and tenant-scoped APIs; approval governance; API tokens; audit log chaining and verification endpoint; retention/export/erasure; encryption; SSO; CSP/security headers; SSRF and webhook replay protections; backups; Prometheus/health monitoring; plan and AI usage limits; Paystack, Flutterwave and M-Pesa billing.
- **Developer and ecosystem:** built-in/custom connectors; connector SDK; MCP server support; marketplace lifecycle; extension manifest/security checks; TypeScript SDK; OpenAPI; workflow templates/snippets; Git Sync.
- **Collaboration and interface:** Virtual Office/realtime collaboration; canvas editing and history; AI workflow generation and chat; execution history/diagnostics; billing and settings surfaces.

### How to read historical checklist entries

- Keep the dated implementation records below as the historical change log. Do not delete or rewrite them merely because the top-level status changed.
- A checked implementation item means the code/test artifact was added or a specific earlier check passed; it does not automatically mean it passed on the current main commit.
- A test marked authored, wired, source-checked, mocked, or pending is not runtime verification.
- Where a phase document claims “complete” but the master/status documents disagree or the exit evidence is absent, use **implementation documented; acceptance pending** until reconciled.
- Update this snapshot whenever new work lands, including commit SHA, changed files, exact test commands/results, migration application state, and remaining gaps.

## Phase 1 — Production foundation and core automation engine

**State:** Implementation work and automated CI/disposable database checks are in place. Phase 1 remains open until local/disposable authenticated E2E, production-like runtime smoke, instrumented AI budget-path verification, representative provider invoice reconciliation, nested execution recovery, and monitoring/alert tests pass. Hosted staging and live Supabase are explicitly deferred until all five development phases are complete.

### Completed / automated evidence
- [x] Execution replay and step inspection foundations.
- [x] Persisted execution checkpoints and replay-oriented SQL coverage.
- [x] Canvas undo/redo, multi-select drag persistence, clipboard copy/paste, and auto-layout foundations.
- [x] Bounded canvas clipboard construction preserves only edges whose endpoints are in the capped copied-node set; regression test added.
- [x] Replay confirmation is enforced at both the API and execution-service boundary; branch checkpoint and confirmed replay runtime scenarios added.
- [x] Nested cancellation is idempotent and traverses already-cancelled descendants so repeated cancellation can repair partial child cancellation.
- [x] Versioned standard-rate pricing catalogue and integer micro-USD arithmetic.
- [x] Organization-scoped, immutable effective-dated pricing profiles for exact provider/model/region/processing-tier/rate-type scopes, with settlement-time lookup, profile-version persistence, strict cache/long-context rate requirements, and owner/admin settings UI.
- [x] Separate organization pricing-profile lookup for RAG embedding SKUs; both chat and embedding profile versions are persisted in the pricing-version attribution.
- [x] Native OpenAI Usage Dashboard Cost CSV and Organization Costs API JSON mappings, plus Anthropic Organization Analytics Cost JSON mapping and authenticated UI import paths.
- [x] Native export subtotal validation, pagination rejection for incomplete reports, strict service-period validation, signed micro-USD conversion, and explicit discount/list-price/credit basis metadata.
- [x] Generic third-party provider invoice line handling for signed usage, markups/fees, taxes, discounts, refunds, credits and adjustments without summing list price as actual cost.
- [x] Disposable SQL regression coverage authored and wired for invoice match classification and organization pricing profile version selection; execution evidence pending.
- [x] Shared AI budget reservation/finalization paths and source inventory.
- [x] Local instrumented E2E scenarios authored for RAG embeddings/completion, workflow AI nodes, generation, explanation, debugging, knowledge ingestion, managed OpenAI completion/embedding integrations, and custom-connector AI execution, including failure retention and budget-denial/no-outbound assertions. Runtime execution remains pending.
- [x] Authenticated Playwright canvas browser scenario authored for dashboard workflow creation, palette node insertion, multi-selection clipboard, undo/redo, auto-layout, save, reload, and graph restoration. Runtime execution remains pending.
- [x] Provider request-ID attribution and request-level invoice matching.
- [x] Invoice duplicate-import, credit adjustment, missing-ID, and ambiguous-ID SQL coverage.
- [x] Main CI quality job on 2026-11-05, run #120.
- [x] Disposable Supabase migrations and SQL integration job on 2026-11-05, run #120.

### Remaining implementation and verification
- [ ] Execute and pass replay behavior across branch decisions, skipped steps, failed nodes, retries, and interrupted workers. The runtime harness now checks that confirmed replay preserves branch/skipped outcomes and that inspecting a completed AI execution neither repeats the provider call nor changes its successful node checkpoint; execution evidence remains pending.
- [ ] Execute and pass the expanded nested workflow runtime scenarios: concurrent depth-three parents, depth-four rejection, child failure propagation, repeated parent-to-child and direct child cancellation, and hard worker restart while a parent waits on a persisted child. Runtime assertions now cover both cancellation directions, reattachment to the same child, fail-closed handling of its interrupted in-flight node, explicit non-retryable `SUBWORKFLOW_DEPTH` diagnostics, and a hard failure instead of silently skipping worker restart when the PID file is absent. Concurrent nested execution now checks persisted depth markers 1–3 and simultaneous running leaf executions during a twelve-second observation fixture across two independent depth-three trees; runtime pass evidence is still pending.
- [ ] Complete authenticated two-user browser E2E using a locally hosted or disposable test deployment, including Virtual Office presence/broadcast and persisted cross-user changes. The new `runtime-integration` CI job provisions local Supabase and Redis, builds and starts the application and worker, bootstraps two users, and runs API plus two-browser E2E.
- [ ] Complete production-like smoke tests against a local/disposable deployment: auth/session, health, API, worker, Redis/queue, workflow trigger and execution, integration callback, and failure responses.
- [ ] Do not provision or connect hosted Supabase, Vercel staging, or any remote deployment during Phases 1–5. After all five phases, the user creates the LaylaFlow Supabase account/project; only then prepare hosted deployment and apply reviewed migrations with explicit authorization.
- [ ] Execute and pass the expanded instrumented AI runtime suite. It now exercises Agent Playground, RAG embedding/completion, workflow AI nodes, generation, explanation, debugging, knowledge ingestion, managed OpenAI completion/embedding integrations, and custom-connector AI success/failure/budget-denial paths. Confirm reservation-before-provider ordering, actual usage/request-ID finalization, conservative failure retention, and no outbound calls after budget exhaustion.
- [x] Agent Playground now carries OpenAI-compatible cache-write lifetime counters (30m/12h) from provider response through ReAct aggregation and durable budget settlement; regression test authored, execution pending. Other AI paths and provider-specific export coverage still require verification.
- [ ] For each AI path, prove budget reservation happens before outbound provider calls and finalization records actual usage/request IDs for success, provider error, timeout, cancellation, and unknown outcome. Prove missing organization context fails closed.
- [x] Propagate 30m/12h cache-write counters from the provider response through Agent Playground, RAG, workflow explain/generate, execution diagnosis, custom connector AI nodes, and managed AI integrations into durable budget settlement; source regression coverage added, runtime execution pending.
- [ ] Run the invoice classification and organization pricing-profile SQL tests against disposable PostgreSQL/Supabase; run the corresponding application/runtime import and settlement tests. Tests are authored and wired but have not been executed in this environment.
- [ ] Validate the native OpenAI Cost CSV/Costs API JSON and Anthropic Analytics Cost JSON mappings against sanitized real exports. Confirm all pages are combined, compare provider export subtotals to imported lines, and reconcile to full invoices including separately billed Priority Tier commitments, credits, taxes, fees and adjustments.
- [ ] Prove request-level reconciliation where exports expose request IDs; leave aggregate rows without request IDs unallocated. Validate duplicate imports, missing/ambiguous IDs and provider-specific billing tiers with real records. Never infer actual invoice charges from standard-rate estimates.
- [ ] Validate organization negotiated/regional/processing-tier profile rates against provider contracts and actual invoice lines. Propagate explicit region/tier metadata from every request path when the provider response does not expose it. Validate third-party native invoice sources and prevent re-importing discounts already included in net provider Cost API amounts.
- [ ] Execute and pass the controlled local health-monitor test suite (healthy/unhealthy transitions, alert delivery, recovery notification, cooldown suppression, and payload redaction); it is now included in the runtime-integration job. Hosted monitoring is post-phase.
- [ ] Publish the Phase 1 completion report with local runtime/browser artifacts, provider reconciliation totals, monitoring evidence, and CI links. Hosted deployment/migration evidence belongs to the post-phase deployment gate.

**Exit gate:** all Phase 1 local/disposable runtime, browser, accounting, invoice, recovery, and monitoring checks above pass on the same release candidate. Hosted Supabase/staging/production checks are not performed during Phases 1–5 and are tracked as post-phase deployment gates. Until the Phase 1 exit gate passes, Phase 2 is blocked.

## Phase 2 — Advanced automation expansion

**State:** Not started as a phase. Existing execution engine, queue/worker, DAG validation, workflow templates, and connector framework are foundations to extend—not systems to replace. Detailed implementation checklist: [PHASE_2_ADVANCED_AUTOMATION.md](PHASE_2_ADVANCED_AUTOMATION.md).

### Remaining work
- [ ] Inventory current trigger, schedule, DAG, loop, router, wait, subworkflow, queue, and worker behavior; produce a gap matrix before changing code.
- [ ] Define and test advanced orchestration semantics using the existing engine: dependency ordering, branching, fan-out/fan-in, bounded loops, cancellation, timeouts, and durable wait/resume.
- [ ] Verify scheduling durability, timezone/DST handling, missed-run policy, overlap policy, and schedule edits/deletions.
- [ ] Verify queue fairness, per-organization concurrency limits, backpressure, poison-job handling, dead-letter/retry policy, and worker shutdown/restart recovery.
- [ ] Complete nested subworkflow context propagation, depth/cycle protections, parent-child cancellation, result propagation, and traceability without creating a second queue or execution engine.
- [ ] Extend existing workflow templates and node abstractions for reusable components: input/output contracts, versioning, compatibility, validation, and safe upgrades.
- [ ] Verify integration framework lifecycle end to end: OAuth refresh/revocation, webhook registration/deletion, pagination, rate limits, idempotent retries, provider error normalization, and credential scoping.
- [ ] Implement only verified missing integration capabilities in the existing integration manager/connector SDK.
- [ ] Define concrete workflow-intelligence gaps and tests (for example, actionable validation/diagnostics); do not add a parallel dashboard or unrelated assistant.
- [ ] Add unit, SQL, queue integration, and authenticated browser tests for every new orchestration behavior.
- [ ] Document operational limits, retry semantics, compatibility, and migration/rollback requirements.

**Phase exit gate:** advanced orchestration and integration workflows pass failure/recovery and multi-tenant runtime tests; no duplicate engine or template system exists.

## Phase 3 — Advanced AI expansion

**State:** Not started as a phase. Existing agent service, orchestrator, tool broker, model normalization, RAG, and budget systems are the base. Detailed implementation checklist: [PHASE_3_ADVANCED_AI.md](PHASE_3_ADVANCED_AI.md).

### Implemented expansion slices
- [x] Slice 53 — atomic revocation of approved, unclaimed agent action proposals; owner/admin UI, append-only revocation event, claim/revoke row-lock race coverage, SQL/API/browser tests authored. Runtime execution and migration application remain pending.
- [x] Slice 54 — red-team agent broker tenant revalidation at provider dispatch and hostile RAG content through real ingestion, chunking, embeddings and retrieval; deterministic regression tests and production guards authored, not executed.
- [x] Slice 55 — versioned provider/adapter capability metadata, context/output limits, embedding dimension compatibility, enforced per-task budgets, Model Policy workspace catalog, task-aware routing and regression/browser coverage authored but not executed.

### Remaining work
- [ ] Map current agent lifecycle and identify exact missing multi-agent coordination behavior before implementation.
- [ ] Implement bounded multi-agent collaboration on existing orchestration: delegation, handoff contracts, shared task state, context boundaries, cancellation, loop limits, and traceable parent/child runs.
- [ ] Enforce organization isolation and per-agent/model/tool budgets throughout handoffs; prevent subagents from bypassing approval and budget policy.
- [ ] Extend autonomous task execution with explicit plan limits, allowed tools, data-access scope, approval checkpoints, cancellation, timeout, and recovery.
- [ ] Extend memory only through existing persisted agent context and knowledge/RAG: retention, deletion, tenant isolation, provenance, retrieval permissions, and prompt-injection defenses.
- [ ] Implement model routing using existing model/provider abstractions with explicit capability matching, availability checks, price/budget checks, data residency constraints where configured, and authorized fallback behavior.
- [ ] Ensure fallback never silently switches to an unpriced, unapproved, or disallowed provider/model.
- [ ] Add evaluation for agent plans, tool selection, task completion, groundedness, refusal boundaries, and regressions; retain reproducible fixtures.
- [ ] Add red-team tests for prompt injection, tool misuse, data exfiltration, cross-tenant retrieval, runaway loops, and budget exhaustion.
- [ ] Verify all agent/model paths in staging with real provider usage attribution and shared budget enforcement.
- [ ] Document model routing policy, memory lifecycle, agent limits, evaluation results, and known failure modes.

**Phase exit gate:** multi-agent and autonomous execution remain bounded, auditable, budgeted, permission-scoped, recoverable, and verified with runtime tests.

## Phase 4 — Enterprise expansion

**State:** Not started as a phase. Existing organization, membership, authorization, approvals, audit ledger, and Virtual Office foundations must be validated and extended. Detailed implementation checklist: [PHASE_4_ENTERPRISE.md](PHASE_4_ENTERPRISE.md).

### Remaining work
- [ ] Map organization and membership lifecycle: invitation, acceptance, expiry, removal, role changes, ownership transfer, suspension, and recovery.
- [ ] Verify tenant isolation for every relevant database table, RPC, API route, background job, storage object, Realtime channel, and audit query.
- [ ] Build an authorization matrix for owner/admin/member/other supported roles and test least privilege across UI and server boundaries.
- [ ] Verify API token scopes, rotation, revocation, expiration, rate limits, and audit events.
- [ ] Complete approval lifecycle tests: proposal creation, reviewer authorization, expiry, rejection, revocation, concurrent decisions, idempotency, and external action replay protection.
- [ ] Verify immutable audit event integrity and retention; ensure logs do not contain credentials, secrets, raw action arguments, or unnecessary provider payloads.
- [ ] Verify Virtual Office presence, broadcasts, persisted state, reconnect behavior, and cross-organization isolation using authenticated multi-user browser tests.
- [ ] Add enterprise operational controls only where requirements are established: audit export, retention configuration, and organization-level policy administration.
- [ ] Test user offboarding and data-access revocation across sessions, tokens, workers, realtime subscriptions, and connected integrations.
- [ ] Document roles, permissions, approval policy, audit guarantees, retention, and incident response.

**Phase exit gate:** enterprise tenant boundaries and privileged actions are consistently enforced and demonstrated by integration and browser tests.

## Phase 5 — Ecosystem expansion

**State:** Not started as a phase. Repository inspection must establish existing support and concrete gaps before implementation. Detailed implementation checklist: [PHASE_5_ECOSYSTEM.md](PHASE_5_ECOSYSTEM.md).

### Remaining work
- [ ] Inventory existing connector catalog, workflow templates, API docs, SDK/client helpers, package formats, and publishing endpoints before designing new capabilities.
- [ ] Define marketplace scope and lifecycle: discovery, installation, ownership, versioning, compatibility, permissions, update, disable, uninstall, and rollback.
- [ ] Define publisher identity and verification, review/approval, package provenance, integrity/signatures, vulnerability handling, revocation, and takedown.
- [ ] Implement marketplace capabilities by extending existing connector/template systems where possible; do not create a parallel extension runtime.
- [ ] Define a supported developer SDK/API contract: authentication, typed requests/responses, pagination, retries, errors, idempotency, versioning, and compatibility guarantees.
- [ ] Provide SDK documentation, runnable examples, test fixtures, and release/version policy.
- [ ] Define safe extension points for nodes/connectors with manifest validation, permission scopes, secret isolation, resource limits, and compatibility checks.
- [ ] Verify third-party code cannot access tenant data, credentials, internal network targets, privileged APIs, or arbitrary execution outside declared permissions.
- [ ] Add publisher lifecycle tests: submit, review, publish, update, rollback, revoke, and uninstall.
- [ ] Add supply-chain controls: dependency/license checks, provenance, reproducible artifact metadata, vulnerability response, and signing/verification where applicable.
- [ ] Verify installation and upgrade paths in a staging tenant with least-privilege permissions and rollback.
- [ ] Document marketplace policies, SDK support guarantees, extension security model, publisher requirements, and incident response.

**Phase exit gate:** third-party extensions are permission-scoped, reviewable, traceable, revocable, and secure under multi-tenant runtime tests.

## Cross-phase release controls

- [ ] Maintain a dated implementation report for every completed job, with files changed and exact test commands/results.
- [ ] Keep main CI green after every commit.
- [ ] Require migrations to pass disposable database tests before staging.
- [ ] Require staging backup/dry-run and explicit approval before applying staging migrations.
- [ ] Never apply staging instructions to production.
- [ ] Require runtime and authenticated browser evidence for user-facing collaboration and workflow behavior.
- [ ] Keep cost estimates separate from actual provider invoice charges.
- [ ] Keep secrets out of source, logs, screenshots, test artifacts, and documentation.
- [ ] Do not describe LaylaFlow AI as production-ready until all relevant release gates are green.

## Current blockers requiring external setup or approval

1. **Supabase account/project:** not created yet by design. The user will create the LaylaFlow Supabase account/project only after all five development phases are complete. Do not connect, provision, restore, or apply remote migrations during the phases.
2. **Deployment environment:** no hosted deployment exists. Use local/disposable infrastructure for all phase verification; create hosting only after all five phases unless the user explicitly changes this sequence.
3. **Authenticated E2E secrets:** configure `E2E_BASE_URL`, `E2E_EMAIL`, `E2E_PASSWORD`, `E2E_SECOND_EMAIL`, `E2E_SECOND_PASSWORD`, `E2E_SUPABASE_URL`, and `E2E_SUPABASE_ANON_KEY` as GitHub Actions secrets.
4. **Monitoring secrets:** configure `APP_HEALTH_URL` and `ALERT_WEBHOOK_URL` for controlled test monitoring; production monitoring follows infrastructure setup.
5. **Provider invoice fixtures/accounts:** provide sanitized representative provider invoice exports through a secure project workflow; do not paste API keys or billing credentials into chat.

- Verified and corrected Anthropic Claude Sonnet 5.5 and Opus 5.5 cache-read rates against the official pricing page; catalog v4 and exact-cost regression assertions are now committed. This updates standard estimates, not invoice actuals.
- Hardened the hard-restart E2E harness to terminate the full worker process tree (not just a package-script wrapper), start the replacement worker directly, and test process-tree traversal independently. The change is committed; runtime execution is still required to verify real process behavior.
- Hardened invoice period validation against year zero and timezone offsets beyond ±14:00; added boundary tests. Added provider-native OpenAI/Anthropic export guidance and explicit limits for aggregate cost reports that lack request IDs.
- Worker restart process-tree shutdown now recognizes zombie/exited Linux process states as stopped, preventing false timeouts while the OS reaps killed children.
### Latest Phase 1 implementation notes — 2026-11-06

- Corrected invoice CSV regression fixtures so extended billing rows are separated by actual newline delimiters; added an empty-dimension-key regression and matching SQL-side validation.
- Removed duplicate worker signal-handler registration; graceful worker shutdown is now single-owner and idempotent.
- These changes are implementation updates only; they have not been executed in this session. Phase 1 remains open. Real provider invoice exports and successful local runtime/browser evidence remain outstanding. No CI audit was performed and no hosted Supabase was used.

## Current verification snapshot

| Check | Result |
|---|---|
| Main commit | `5cc8372e6a3f9b5c616899bd96f1a5678ab41285` |
| CI run #120 quality | Passed |
| CI run #120 disposable database integration | Passed |
| CI run #120 production smoke | Skipped — staging secrets/deployment absent |
| CI run #120 authenticated multi-user browser E2E | Skipped — staging secrets/deployment absent |
| CI run #120 release-readiness | Skipped |
| Supabase project/account | Not created by design until all five phases finish |
| Real provider invoice reconciliation | Not yet verified |
| Phase 1 | Open; local/disposable runtime E2E, provider runtime/invoice evidence, and monitoring verification remain required; hosted Supabase is deferred |
| Phase 2–5 | Not started; blocked by phase sequence |

- **Invoice SQL regression fidelity (2026-11-07):** corrected the database-side control-character regression fixtures to construct actual newline/tab characters with PostgreSQL `chr(10)` and `chr(9)`; the earlier escaped E-string fixtures represented literal backslash sequences and did not prove rejection. Added the same database-side regression for a request ID containing a newline. Commit: `51c1dd1`. The SQL suite remains authored but unexecuted in this session.

- **Invoice request-ID validation parity (2026-11-07):** added a parser regression for a quoted request ID containing a newline, matching the corrected disposable SQL RPC case. Commit: `95a7ddc`. Parser and SQL tests remain unexecuted in this session.

- **Versioned provider pricing expansion (2026-11-07):** catalog v5 adds current OpenAI GPT-6 Astra, GPT-6.1 Sol, and GPT-6.1 Terra standard rates, 272K long-context rates, and distinct 30-minute/12-hour cache-write rate fields. GPT-6 Luna's cache-write fields now use the same OpenAI lifetime semantics. Added unit/runtime-script regressions for short/long context, both write lifetimes, and invalid token-category totals. Official pricing references are recorded in `docs/AI_PRICING_CATALOG.md`. Commits: `aad89f1`, `963510a`, `bba8fe9`, `48bb5e1`, `42f0ce3`. **Not executed in this session.** OpenAI usage extraction does not yet report cache-write lifetime token counts, so those rates are only applied when exact counts are supplied; this is not actual invoice reconciliation.

- **Pricing regression expectation correction (2026-11-07):** corrected the GPT-6.1 Sol and Terra long-context test totals to multiply the entire 272,001-token request at the long-context rate, as the provider specifies. Commits: `581ea73`, `f97729a`. Expected values were checked arithmetically; the TypeScript/runtime tests remain unexecuted.
- **Exact cache-token validation (2026-11-07):** changed OpenAI prompt/cache category comparison to `BigInt` arithmetic so individually safe token counters cannot overflow a JavaScript `Number` sum and bypass validation. Added a `Number.MAX_SAFE_INTEGER` boundary regression. Commits: `fda81af`, `3db1079`. Tests are authored, not executed.


### Phase 1 — Exact provider cache-usage validation

- [x] Replaced JavaScript floating-point addition in Anthropic cache-write lifetime reconciliation with exact `BigInt` arithmetic before accepting a reported usage breakdown.
- [x] Added regression coverage for matching and mismatching aggregate versus 5-minute/1-hour lifetime counts through the real exported usage extractor.
- Changed files: `src/services/ai-budget.ts` and `src/__tests__/45-ai-cost-accounting.test.ts`.
- Commits: `7664ce1` (service), `979412e` (regression test).
- Verification: code and tests committed; tests were not executed in this continuation. This is usage-integrity validation only; it does not establish actual provider invoice reconciliation.


### Phase 1 — Invoice reconciliation response consistency and CSV regression fidelity

- [x] Fixed the invoice-import POST handler to refresh the same request-level reconciliation RPC used by GET, instead of calling the legacy period-only summary. This keeps import response metadata aligned with the UI's matched/unallocated request attribution view.
- [x] Added a regression assertion that the POST handler uses request-level reconciliation.
- [x] Corrected the request-ID control-character CSV fixture to contain an actual newline at runtime; the previous fixture encoded a literal backslash-plus-n and did not exercise the parser's control-character rejection.
- Commits: `e12f207` (route), `0b2733c` (fixture), `491137d` (route regression).
- Verification: tests authored; not executed here. Real sanitized provider-native exports are still required to prove invoice mapping and totals.


### Phase 1 — Exact custom-connector and workflow usage totals

- [x] Custom-connector AI usage now sums input, output, and Anthropic cache token counters with `BigInt` and accepts the reported total only when it remains within JavaScript's safe-integer range. Otherwise it conservatively finalizes against the reservation.
- [x] Custom-connector provider request IDs now reject control characters before persistence.
- [x] Workflow AI usage extraction now requires safe non-negative integer provider counters, sums with `BigInt`, and caps only after exact addition. Malformed, fractional, or unsafe usage retains the reservation.
- [x] Added regression coverage for unsafe counters, fractional usage, embedding additions, upper-bound capping and request-ID sanitization.
- Commits: `c95bd5d`, `574a4ca`, `51554fd`, `9156d23`, `99d05e8`, `fa8b350`.
- Verification: tests authored, not executed in this continuation. This closes unsafe arithmetic paths; provider invoice reconciliation still requires real sanitized provider exports and runtime verification.

- Follow-up test-fixture correction: the source-level request-ID regex assertion now uses the correctly escaped TypeScript string literal (`6e6cb37`).


### Phase 1 — Agent provider usage integrity

- [x] OpenAI agent usage no longer trusts a missing or inconsistent provider `total_tokens`; it derives the total from validated prompt and completion counters.
- [x] Anthropic cache-write lifetime counts and aggregate totals are validated with exact integer arithmetic; malformed cache counters make usage untrusted.
- [x] OpenAI cached-token metadata is validated when present; malformed values no longer silently become zero-cost cache usage.
- [x] ReAct multi-iteration token aggregation uses exact integer sums. If any accumulated counter exceeds the safe integer range, usage is marked incomplete so budget finalization retains the reservation.
- [x] Added source regression coverage in `src/__tests__/44-ai-usage-attribution.test.ts`.
- Commits: `7ff425a`, `6c0893a`, `e9f625f`, `d93455c`, `a988aca`.
- Verification: regression tests authored but not executed; this remains an implementation change, not a production acceptance claim.


### Phase 1 — Actual provider attribution for routed agents

- [x] Completed agent runs now persist the provider that actually served the successful routed attempt, not only the provider selected before fallback routing.
- [x] Added regression coverage for the route-to-audit provider handoff.
- Commits: `109fe31`, `d4678a1`, `0dae6af`.
- Verification: tests authored, not executed. Failed-attempt attribution and live provider reconciliation remain acceptance work.

- Follow-up: failed routed agent runs also record the last attempted provider/model in the audit row, rather than leaving the initial provider attribution (`c4169c6`, `ed220dc`). Regression coverage added; tests not executed.


## Latest Section 1 implementation — 2026-11-07

- [x] Extended durable AI usage accounting with separate 30-minute and 12-hour cache-write dimensions, matching the already-catalogued OpenAI cache-write lifetime rates.
- [x] Added a v3 atomic finalization RPC that validates and persists the two new counters alongside existing cache reads, Anthropic 5-minute/1-hour writes, usage totals, pricing version and estimate.
- [x] Extended shared usage extraction to accept explicit normalized cache-write lifetime fields; missing values are not inferred.
- [x] Added regression coverage for extraction, pricing calculation, and database RPC/migration wiring.
- [ ] Execute the new Bun regression and disposable PostgreSQL migration tests; no pass is claimed.
- [ ] Wire provider-native usage fields only where the provider actually reports them; validate cache-write semantics against sanitized provider responses.
- [ ] Build and validate provider-native invoice export adapters from sanitized OpenAI/Anthropic exports; reconcile exact request IDs and unallocated invoice charges.
- [ ] Validate taxes, fees, credits/refunds, discounts, negotiated rates, regions, tiers and third-party charges against actual invoice totals.

Changed files: `src/services/ai-budget.ts`, `supabase/migrations/0059_ai_extended_cache_write_accounting.sql`, `src/__tests__/45-ai-cost-accounting.test.ts`, `docs/AI_PRICING_CATALOG.md`, `docs/AI_INVOICE_RECONCILIATION.md`, `docs/PHASE_1_PRODUCTION_FOUNDATION.md`, `docs/REMAINING_WORK_ALL_PHASES.md`.
Commits: `944dd25`, `4906756`, `359b764` plus documentation updates.


### Section 1 follow-up — provider cache usage propagation (2026-11-07)

- [x] Extended the OpenAI-compatible response parser for explicit 30-minute and 12-hour cache-write counters; malformed supplied values make usage untrusted.
- [x] Extended exact multi-iteration agent usage aggregation and RAG usage typing for both counters.
- [x] Persisted the dimensions through the new v3 budget finalization RPC and the versioned pricing calculator.
- [x] Added regression coverage for extraction, pricing, overflow-safe aggregation wiring and database migration/RPC wiring.
- [ ] Run the new Bun tests and disposable PostgreSQL migration tests; they have not been executed in this work session.
- [ ] Validate that the actual provider response format used by configured OpenAI models reports these optional counters; absent fields remain zero/unknown and are never inferred.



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


### 2026-11-07 — Section 1 accounting verification blockers and migration ordering repair

- [x] Corrected duplicate Supabase migration version prefixes. The MCP migrations formerly sharing versions 0059, 0060 and 0061 are now ordered as 0064, 0065 and 0066, after the existing AI governance migrations. The two duplicate prefixes (0059 and 0060) are eliminated.
- [x] Added `scripts/check-migration-versions.mjs` and made `test:db` run it before the local Supabase reset. This catches invalid migration filenames and duplicate numeric versions before the database test command starts.
- [x] Rechecked the repository migration tree after the rename: 70 migration files and no duplicate numeric version prefixes.
- [ ] Execute `bun run test:db` on a machine with Bun, Docker and Supabase CLI; this execution environment has none of those tools and no PostgreSQL client, so neither SQL test has been run here.
- [ ] Execute runtime tests for native imports, effective pricing-profile selection, and shared budget settlement after the disposable database reset.
- [ ] Validate OpenAI Cost CSV and all-page Organization Costs API JSON using sanitized real exports; validate both flattened and legacy bucketed Anthropic Analytics Cost JSON using sanitized real exports.
- [ ] Reconcile export subtotals to actual provider invoices, separately accounting for credits, refunds, taxes, fees and Anthropic Priority Tier commitment charges. Do not add Anthropic list_amount to net cost or count discounts twice.
- [ ] Validate regional and negotiated rates against signed contracts and invoice line items; no contract rates or actual invoices have been supplied, so profile values remain configuration capability, not verified customer rates.
- [ ] Validate third-party native billing exports and their signed adjustments against actual source invoices. Generic normalized signed-line import is available but is not evidence that any specific third-party export has been validated.
- [x] Implement trusted server-managed and encrypted per-credential region/tier/rate-type scope configuration, with tenant credential and BYOK isolation; [ ] validate configured values against actual provider accounts and contracts.
- Verification boundary: no hosted Supabase project was connected, no hosted migration was applied, no CI audit was performed, and no tests are claimed as passing.

### Remaining work across all five phases — current gate

| Phase | State | Remaining work before exit |
|---|---|---|
| 1 — Production foundation and core automation engine | In progress; blocking | Run disposable SQL/runtime/browser tests; finish SQL/runtime execution and the remaining empirical export, invoice, contract and third-party billing validations; trusted-scope plumbing is implemented but still needs real-account verification; verify end-to-end trigger, queue, worker recovery, AI budget, idempotent side effects and multi-user behavior on local disposable infrastructure. |
| 2 — Advanced automation | Not started | Build and test advanced scheduling, reusable workflow composition, richer event triggers, data transformation and robust cross-workflow orchestration after Phase 1 passes. |
| 3 — Advanced AI | Not started | Complete governed model routing, agent/tool permissions, memory/RAG quality controls, evaluations and AI observability after Phase 1 passes. |
| 4 — Enterprise | Not started | Complete enterprise tenancy, SSO/SCIM, policy administration, audit/compliance exports, retention controls and enterprise operations after earlier phases are complete. |
| 5 — Ecosystem | Not started | Complete public developer integrations, connector SDK/catalog, API/webhook ecosystem, marketplace/publishing and partner documentation after earlier phases are complete. |

All phase exit criteria remain subject to real runtime and integration tests. Hosted Supabase setup and deployment remain deferred until all five phases are implemented.

### 2026-11-08 — Section 1 provider attribution expansion

- [x] Fixed workflow AI Agent/OpenAI completion usage extraction to retain provider pricing dimensions and cache counters.
- [x] Added exact Anthropic cache-read/cache-write token aggregation to workflow execution usage accounting.
- [x] Added server-managed provider pricing scope configuration via documented environment variables.
- [x] Added encrypted per-credential trusted pricing scope settings for OpenAI, Anthropic and Gemini API keys; exposed them in Settings → Credentials and validated them at credential creation.
- [x] Prevented global environment scope from being used for tenant-owned API credentials and Agent Playground BYOK calls. Provider/trusted metadata conflicts fail closed.
- [ ] Run targeted Bun tests for the new workflow, RAG, integration, credential and BYOK cases.
- [ ] Run SQL tests and runtime budget/profile tests against disposable local Supabase/PostgreSQL.
- [ ] Validate configured region/tier/rate type against real provider account settings, actual contracts and invoice lines.
- [ ] Continue remaining Section 1 blockers: sanitized OpenAI/Anthropic exports, invoice subtotal reconciliation, taxes/credits/fees/Priority Tier commitments, third-party native billing validation.
- Phase 1 remains blocking. Phases 2–5 remain not started; no phase transition is authorized until Phase 1 runtime/integration exit criteria pass.
### 2026-11-08 — BYOK settlement and custom connector scope isolation
- [x] Carried the Agent Playground BYOK no-environment-fallback flag through durable agent audit finalization into the budget settlement call.
- [x] Isolated custom-connector AI usage from deployment-wide pricing scope; its credential-specific scope is used when present.
- [ ] Execute the targeted tests and verify these credential-source distinctions in the full local runtime.

### 2026-11-08 — Local-only test execution infrastructure expansion

- [x] Replaced the fragile inline test:db shell chain with scripts/test-disposable-db.mjs. It preflights Docker/Supabase CLI/psql, refuses to reset an already-running local stack, starts the dedicated laylaflow-ai-local Supabase stack, verifies its API URL is loopback-only, applies all migrations, runs the AI invoice classification and organization pricing-profile SQL tests plus the other SQL suites and lease-concurrency test, and stops the disposable stack.
- [x] Added scripts/test-runtime-local.mjs to start disposable local Supabase and Redis, build the production app/worker with local-only configuration, use the loopback fake AI provider, bootstrap temporary owner/member accounts, run authenticated API runtime E2E, and clean up services.
- [x] Added optional authenticated browser E2E to the same isolated runtime through test:runtime:browser:local.
- [x] Added test:phase1:local to run SQL and authenticated API runtime suites sequentially.
- [x] Documented prerequisites, commands, cleanup and the no-hosted-Supabase boundary in docs/LOCAL_TESTING.md.
- [ ] Execute these new local runners on a machine with Docker, Supabase CLI, Bun, psql and project dependencies; scripts are committed but have not been executed in this editing environment.
- [ ] Execute the browser variant with Playwright and Chromium installed.
- [ ] Fix every runtime, SQL or browser failure revealed by those executions; do not mark tests passed based on authored scripts.
- [ ] Continue the empirical provider export, invoice, contract and third-party billing validations listed above. These require actual sanitized source documents and are not replaced by synthetic fixtures.
- [x] Fixed the hard-restart E2E worker lifecycle so the replacement worker is detached from the smoke-test process and remains owned by the outer disposable runtime runner; piped app/worker logs safely after process spawn.
- [x] Expanded authenticated runtime E2E to create a scoped organization pricing profile through the API, verify exact effective-dated profile selection and missing-scope fail-closed behavior through the service-role RPC, import a synthetic local invoice line through the invoice API, and assert request-level reconciliation against the fake provider request ID.
- [x] Added a real local database budget-settlement exercise that calls reserveAiRunBudget/finalizeAiRunBudget against the disposable Supabase database; it asserts exact negotiated profile version/cost persistence and usage-incomplete/no-cost behavior when required scope is absent.
- [x] Added authenticated API runtime fixtures for OpenAI Cost CSV, OpenAI Costs API JSON, flattened Anthropic Analytics Cost JSON and legacy bucketed Anthropic Cost JSON. Each route import validates an independent export subtotal and verifies aggregate provider costs remain unallocated (no fabricated request IDs).
- [x] Added `test:phase1:browser:local` as the single offline command for the complete local SQL + API runtime + authenticated browser E2E sequence.
- [x] Added local runtime coverage for third-party normalized billing with seven signed AWS Bedrock fixture lines (usage, fee, tax, discount, credit, refund, adjustment), exact net subtotal validation and unallocated-line reconciliation. [ ] Real AWS/third-party native exports and source invoice validation remain pending.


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

## Latest implementation record — 2026-11-08 (AWS CUR rejection hardening)

- [x] Fixed AWS CUR mapper behavior so malformed supplied usage timestamps are rejected; only absent usage boundaries may fall back to the validated billing period.
- [x] Added unit coverage for invalid usage start/end timestamps and the valid omitted-boundary case.
- [x] Added authenticated local runtime API rejection cases and a database assertion that rejected malformed CUR invoices persist zero invoice lines.
- Commits: `9ccdcb9`, `5ace64d`, `0bf8984`.
- Verification: tests authored and committed; execution pending. No hosted Supabase, remote migration or deployment used.
- [x] Tightened Bedrock service isolation to the exact `AmazonBedrock` CUR product code and added a regression for misleading substring matches. Commits: `252b589`, `e1b1ae2`, `4521c04`.

### 2026-11-08 — Organization pricing interval integrity

- [x] Enforced non-overlapping half-open effective periods for the same exact organization/provider/model/region/tier/rate-type scope; adjacent versions remain valid.
- [x] Corrected the historical-version SQL fixture, added an overlapping-insert rejection case, and mapped the database conflict to a clear owner/admin API validation response with source regression coverage.
- Commits: `49ea112`, `91923e5`, `9f2b6fe`, `daf75a8`.
- Execution evidence remains pending; no hosted Supabase or remote migration was used.
- [x] Added an authenticated local runtime scenario that attempts an overlapping later-start pricing profile and asserts the owner API rejects it with the documented conflict. Commits: `e9c412a`, `71a46cf`; execution pending.
- [x] Added standalone `test:ai-cost-accounting` and wired it into `test:runtime:local` before invoice reconciliation and runtime E2E, ensuring cache/pricing/budget unit coverage is included in the Phase 1 local command. Commits: `ef0ac7e`, `01eb894`, `7d48319`.
- [x] Local runtime preflight now includes the standalone Node pricing/model compatibility and normalized invoice CSV parser suites in addition to Bun accounting/reconciliation suites. Commit: `eb51237`; execution evidence pending.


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

### Phase 1 implementation update — scheduled occurrence preservation (2026-11-08)

- Fixed a scheduler data-loss path: transient workflow/project lookup errors no longer masquerade as missing or inactive resources and no longer advance `next_run_at`. The occurrence remains claimed for bounded retry.
- Added source regression tests in `src/__tests__/67-schedule-lookup-recovery.test.ts`; corrected the escaped-newline assertion in the stuck-execution cleanup regression suite.
- Commits: `2315a97`, `c47463d`, `7635cc2`.
- Tests have not been executed. Phase 1 remains open pending runtime/database/browser verification and provider invoice artifacts.

### Phase 1 implementation update — worker startup retry (2026-11-08)

- Fixed a worker recovery blocker: a rejected startup promise is now cleared after failure, so temporary Redis/queue startup errors do not permanently prevent worker startup retries.
- Added regression coverage in `src/__tests__/68-execution-worker-startup-retry.test.ts`.
- Commits: `55df739`, `7c10f2c`. Runtime tests remain pending.

### Phase 1 implementation update — credential lookup failure handling (2026-11-08)

- Fixed credential resolution swallowing the `safeSingle` database error. Temporary database failures now fail the node attempt explicitly for worker recovery; absent or undecryptable credentials remain fail-closed.
- Added `src/__tests__/69-execution-credential-recovery.test.ts`.
- Commits: `5556ce1`, `c31cd02`. Runtime verification remains pending.
- Follow-up hardening: creator/ownership lookup for executions now fails explicitly on database errors instead of silently returning `null`; added to `src/__tests__/69-execution-credential-recovery.test.ts`. Commits: `db654e2`, `13410be`, `2f84b19`.

### Phase 1 implementation update — checkpoint recovery safety (2026-11-08)

- Fixed a potentially duplicate-side-effect path: the engine now refuses to resume from trigger-only context when the persisted checkpoint context cannot be read. Replay lookup errors are also surfaced distinctly from missing executions.
- Added `src/__tests__/70-execution-checkpoint-read-fail-closed.test.ts`.
- Commits: `7aa8b68`, `b7e6dc2`. Runtime verification remains pending.


### 2026-11-08 — Worker lease uncertainty handling

- [x] Preserved recoverable execution state when a heartbeat RPC error makes worker lease ownership uncertain; normal execution failures still persist guarded terminal status. Added `src/__tests__/71-worker-uncertain-lease-recovery.test.ts`.
- [ ] Execute the source regression and stale-running worker recovery tests locally. Runtime proof remains pending.

### 2026-11-08 — Sub-workflow lookup retry safety

- [x] Fixed transient child workflow lookup errors to return retryable `SUBWORKFLOW_LOOKUP_UNAVAILABLE`; actual absence remains permanent `SUBWORKFLOW_NOT_FOUND`. Added `src/__tests__/72-subworkflow-lookup-recovery.test.ts`.
- [ ] Execute the retry and nested workflow runtime tests locally; source coverage is not runtime evidence.

### 2026-11-08 — Execution creation lookup safety

- [x] Prevented transient workflow lookup and uniqueness-recovery read errors from being treated as absent workflows/executions. Added `src/__tests__/73-execution-creation-lookup-recovery.test.ts`.
- [ ] Verify concurrent trigger, replay-retry, and schedule-run deduplication under actual local database concurrency.

### 2026-11-08 — Scheduled occurrence commit handling

- [x] Fixed unchecked schedule occurrence state writes so a failed DB commit cannot be silently treated as settled. Existing claim-timeout recovery retries safely using deterministic scheduleRunKey. Added `src/__tests__/74-schedule-occurrence-commit.test.ts`.
- [ ] Run scheduler claim/commit failure and concurrency integration tests locally.

### 2026-11-08 — Nested cancellation completion signaling

- [x] Cancellation no longer reports success if a parent was cancelled but child enumeration failed. It exposes incomplete subtree cancellation so the idempotent operation can be retried. Added `src/__tests__/75-nested-cancellation-recovery.test.ts`.
- [ ] Verify parent/child cancellation races and retries under actual runtime concurrency.

### 2026-11-08 — Worker execution lookup error classification

- [x] Separated worker execution database lookup errors from true missing records so transient read failures can retry. Added `src/__tests__/76-worker-execution-read-recovery.test.ts`.
- [ ] Verify with actual worker/queue/database failure injection.

### 2026-11-09 — Workflow AI settlement recovery

- [x] Prevented a successful workflow AI provider result from being discarded solely because the usage-ledger finalization call failed. The engine now logs the scoped failure, preserves the node result for checkpointing, and leaves the reservation available for reconciliation. Regression source coverage: `src/__tests__/43-ai-governance-budget.test.ts`.
- [ ] Add/verify operational reconciliation for reservations left pending after repeated finalization failures; execute the failure-injection test against disposable local PostgreSQL/Supabase.
- Commit references: `d8da781`, `3ede14c`. Runtime verification remains pending.


### 2026-11-09 — Engine interruption recovery

- [x] Worker no longer converts a thrown execution-engine error into generic terminal failure before stale-lease reconciliation. This preserves ambiguous in-flight node records so recovery can fail closed rather than hiding a potentially completed provider side effect. Deterministic node failures remain committed through the engine's transactional failure RPC.
- [x] Added regression source coverage in `src/__tests__/71-worker-uncertain-lease-recovery.test.ts`.
- [ ] Execute failure-injection tests against disposable local PostgreSQL/Redis: provider success followed by checkpoint write failure must produce an explicit unknown outcome, never an automatic repeated side effect.
- Commits: `b4d47e6`, `bafcc69`. Tests are authored, not executed.




### 2026-11-09 — Phase 1 gate wiring and completion report

- [x] Added missing invoice-classification (`0063`) and organization-pricing-profile (`0064`) SQL regression files to the CI disposable database job, aligning it with `scripts/test-disposable-db.mjs`.
- [x] Added regression coverage to keep CI/local SQL and runtime gate wiring aligned.
- [x] Published `docs/PHASE_1_COMPLETION_REPORT.md` with the exact implementation evidence, verification commands, and exit conditions.
- [ ] Execute the disposable database, worker crash/recovery, full local runtime, authenticated two-user/two-browser, lint/typecheck/build suites on one commit and retain logs.
- [ ] Reconcile sanitized real provider exports/invoices and trusted pricing schedules; synthetic fixtures cannot close this requirement.
- Commits: `b2eddfd`, `fd18fb6`, `33287fe`. Phase 1 remains uncertified until the pending evidence exists.

### 2026-11-09 — Atomic AI budget reservation attribution

- [x] Removed the split-write gap between reservation creation and provider/model attribution. A single database RPC now commits both or rolls both back while retaining the existing per-organization budget lock.
- [x] Added migration `0075`, SQL regression `0075_ai_budget_atomic_attribution.sql`, source regression coverage, and local/CI SQL test wiring.
- [ ] Execute the new SQL regression and affected Bun AI route/model-gate tests on the disposable local stack.
- [ ] Continue the distinct recovery task for reservations retained after a provider result is checkpointed but cost finalization repeatedly fails; never release a reservation when provider outcome is unknown.

### 2026-11-09 — Durable AI settlement recovery, timeout persistence and retry tests

- [x] Added durable, sanitized pending-usage snapshots to the shared AI finalization path before price-profile and settlement writes; no prompt/output/credential/provider response data is stored.
- [x] Worker reconciliation now covers direct AI routes and workflow AI. A pending snapshot permits retrying cost/usage settlement; legacy workflow rows require a successful node checkpoint. Unknown or incomplete outcomes remain reserved.
- [x] Added migration `0076`, SQL regression, unit failure-injection coverage and an authenticated local Supabase runtime reconciliation script.
- [x] Added migration `0077` to persist the bounded per-node timeout setting and restore it on queue recovery, stale-worker recovery, replay and explicit retry. It is wired into local and CI DB test lists.
- [x] Expanded Phase 1 runtime E2E for timeout and cancellation of accepted-but-delayed provider requests, checkpoint resume without repeating a completed AI call, failed pure-node retry, no-provider retry after a completed AI side effect, and read-only inspection.
- [ ] Execute migrations `0075`–`0077` and their SQL tests against disposable local PostgreSQL/Supabase; execute the affected Bun tests, worker/queue runtime suite and authenticated browser suite; fix any failures and rerun on one commit.
- [ ] Validate OpenAI, Anthropic, AWS Bedrock and any included third-party actual invoices/exports plus negotiated pricing evidence. This cannot be closed by synthetic fixtures; provide sanitized artifacts or explicitly exclude an unvalidated provider from the billing claim.
- Phase 1 remains the only active phase. Phase 2 remains blocked until these runtime and billing gates pass.

### 2026-11-09 — AI pending-settlement evidence hardening

- [x] Save pending usage before attempting reservation attribution lookup, so a transient read outage does not discard settlement evidence.
- [x] Enforce a database allowlist and bounds for pending usage metadata; reject prompt/output/provider-body fields and malformed counters or IDs.
- [x] Use the database reservation amount for failed or usage-unreported outcomes, preventing undercharging through an incomplete caller payload.
- [ ] Execute the updated migration 0076 SQL regression and the full AI reconciliation test suite on disposable local PostgreSQL/Supabase.

### 2026-11-09 — AI usage completeness and no partial cost

- [x] Require explicit provider usage completeness before persisting billable token splits/cache/embedding dimensions; normalize an absent completeness flag to unavailable.
- [x] Retain the full reservation and mark cost as usage-incomplete when usage is unreported, missing or ambiguous; do not estimate cost from partial dimensions.
- [x] Added unit/runtime coverage and SQL validation for NULL settlement status.
- [ ] Run Bun, disposable SQL and authenticated runtime tests. Phase 1 remains open until the required runtime evidence and real provider billing evidence exist.

### 2026-11-09 — AI recovery backlog fairness

- [x] Pending AI settlement and legacy workflow reconciliation now persist per-row attempt timestamps, order by oldest attempt, and revisit unresolved rows after the grace period instead of repeatedly scanning the same first batch.
- [x] Added a 101-row fairness regression and SQL timestamp lifecycle assertion.
- [ ] Execute the Bun and disposable SQL tests; runtime certification remains pending.

### Phase 1 — Stable native invoice import identities (2026-11-09)

- [x] Replaced row-position-derived IDs for native OpenAI Cost CSV/Costs API, Anthropic Cost API and AWS Bedrock CUR lines without source IDs with deterministic SHA-256 fingerprints of canonical billing dimensions; repeated dimension groups receive amount-ordered occurrence suffixes, while amount itself remains an immutable fact checked by the database so revised charges conflict instead of becoming duplicate spend. Regression coverage also checks that a changed amount retains the same fallback identity.
- [x] Identical repeated rows retain distinct deterministic occurrence IDs; reordering unrelated rows no longer bypasses invoice duplicate-import protection.
- [x] Added regression tests for row-order stability across all four native mapper paths and duplicate-row stability.
- **Changed files:** `src/lib/ai-provider-export-mappers.ts`, `src/__tests__/46-ai-invoice-reconciliation.test.ts`, `docs/PHASE_1_PRODUCTION_FOUNDATION.md`, `docs/REMAINING_WORK_ALL_PHASES.md`.
- **Verification:** authored, not executed. No CI audit, hosted Supabase, remote migration or deployment was performed.

### Phase 1 — Anthropic refreshed-report idempotency (2026-11-09)

- [x] Removed volatile `data_refreshed_at` from persisted immutable invoice dimensions while retaining the API freshness gate.
- [x] Extended the native export regression to prove that refreshed and reordered Anthropic report snapshots keep the same invoice-line identities.
- **Changed files:** `src/lib/ai-provider-export-mappers.ts`, `src/__tests__/46-ai-invoice-reconciliation.test.ts`, `docs/PHASE_1_PRODUCTION_FOUNDATION.md`, `docs/AI_INVOICE_RECONCILIATION.md`, `docs/REMAINING_WORK_ALL_PHASES.md`.
- **Verification:** authored, not executed; no CI or hosted Supabase was used.

### Phase 1 — Native invoice timestamp fail-closed behavior (2026-11-09)

- [x] OpenAI Cost CSV and Anthropic Cost API mappers reject malformed supplied start/end boundaries instead of silently replacing them with service-period boundaries.
- [x] Kept explicit fallback behavior only for omitted optional timestamps and added regressions for invalid and omitted boundaries.
- **Changed files:** `src/lib/ai-provider-export-mappers.ts`, `src/__tests__/46-ai-invoice-reconciliation.test.ts`, `docs/PHASE_1_PRODUCTION_FOUNDATION.md`, `docs/AI_INVOICE_RECONCILIATION.md`, `docs/REMAINING_WORK_ALL_PHASES.md`.
- **Verification:** authored, not executed; no CI or hosted Supabase was used.


### 2026-11-17 — Phase 1 disposable SQL runner integrity

- [x] Removed the duplicate `0079_review_digest_counts_run_requests.sql` invocation from `scripts/test-disposable-db.mjs`.
- [x] Added a fail-fast duplicate-path guard so future repeated SQL test entries cannot silently run twice or inflate the reported test count.
- Changed files: `scripts/test-disposable-db.mjs`, `docs/PHASE_1_COMPLETION_REPORT.md`.
- Commits: `98c85a5cca9a476baabb1ab517720ce3e599c6f9` (runner), `5832ca2bd13580e11f78d016a71ac6ab6fbc78ab` (completion report).
- Verification: GitHub contents were fetched before the edits and writes were committed to `main`. Runtime execution was not possible in this session because the repository checkout and Bun/Docker/Supabase/PostgreSQL runtime are not mounted here. The database suite remains unverified; no hosted Supabase or remote migration was used.


### 2026-11-17 — Phase 1 disposable database preflight

- [x] Moved SQL test inventory validation ahead of local Supabase startup and database reset.
- [x] Added fail-fast checks for duplicate and missing SQL test files; retained the dedicated `laylaflow-ai-local` project guard.
- Commit: `ac4cf7c7c7a9d7c070d51c02177274f51e90ce2a`.
- Verification boundary: 26 unique SQL paths confirmed by reading the committed source; runtime execution remains pending because local Bun/Docker/Supabase/PostgreSQL is unavailable in this session. This is runner hardening, not a passing database suite.


### 2026-11-17 — Phase 1 provider invoice CSV parser hardening

- [x] Reject malformed quote placement in provider cost exports instead of silently accepting malformed financial rows.
- [x] Preserve valid quoted commas and escaped quotes; add regression coverage for OpenAI CSV and AWS Bedrock CUR using the shared parser.
- Commits: parser `2ef0c62cf250f0d519847181f521614422c1340f`, tests `ad8cd9cf1de752d4ac14ec5f60efe5b78b043751`, completion report `33bf8a9a209b8f464c33be15803900c711a24e5b`.
- Verification boundary: committed source and tests were fetched from `main`; Bun execution remains pending. This does not close provider invoice reconciliation or Phase 1's runtime acceptance gate.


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


## 2026-11-17 — Resume checkpoint/source-snapshot consistency

- [x] Fail closed when a successful/skipped checkpoint selected for resume has no corresponding node in the source execution's persisted workflow snapshot. This prevents stale/orphaned checkpoint output from being reused solely because a node ID happens to exist in the current workflow.
- [x] Added regression cases for an orphaned checkpoint whose ID matches a current node and for an ID absent from both definitions.
- Changed files: `src/services/execution-resume.ts`, `src/__tests__/137-resume-execution.test.ts`.
- Commits: `d016b2f5ad03b8315353b3836860b0b19894a3da`, `937b50c675df1e5bde5afa50e14597d935086201`.
- Verification: GitHub source read-back is pending; tests are authored but not run because this session has no Bun/repository runtime. No hosted Supabase, remote migration, or deployment was used. Phase 1 exit gate remains open.


### 2026-11-17 — Generic HTTP write failure classification

- [x] Corrected `http_request`: POST/PUT/PATCH/DELETE responses with HTTP 5xx are now classified as `PROVIDER_OUTCOME_UNKNOWN` and non-retryable rather than successful node outputs. A server error does not prove that the remote side effect was not committed.
- [x] Added regression contract coverage and a production-verifier guard.
- Changed files: `src/services/node-executors/http.ts`, `src/__tests__/55-checkpoint-and-action-identity.test.ts`, `scripts/verify-production.mjs`.
- Commits: `d812d0da45dd2f25ddea40ba644846f9f88b4e16`, `54696bac74f43293ab6582af7f7a4b860ab70b8e`, `ac6166a255b3913d0682cbf8f5d9c0e1f31ce094`.
- Verification: implementation/test/verifier source committed; no Bun, typecheck, or runtime tests executed. Phase 1 remains open. No hosted Supabase or remote migration used.

- Follow-up hardening: the 5xx write classification was moved to immediately after redirect handling, before response-body consumption. A truncated/failed 5xx response body therefore cannot prevent the ambiguous outcome from being recorded. Commit: `9c3a2d087dc84762a061a057f513429245d35d33`.


## 2026-11-17 — Preserve unknown outcomes for HTTP write transport failures

- **Follow-up defect found:** after an HTTP write was dispatched, a socket/timeout/connection exception was rethrown and the node runner classified it as a generic retryable error. A failure while reading a successful or error response body could do the same. Neither case proves the remote side effect was not committed, so the failed workflow could be offered an unsafe full-workflow retry.
- **Implementation:** `src/services/node-executors/http.ts` now maps non-URL-safety transport failures for POST/PUT/PATCH/DELETE to `PROVIDER_OUTCOME_UNKNOWN` with `retryable: false`. It also applies the same fail-closed classification if a write response body cannot be consumed completely, retaining the received HTTP status where available. GET/HEAD/OPTIONS transport failures retain their existing retry behavior; unsafe URL rejections remain definitive and non-retryable.
- **Regression coverage:** `src/__tests__/55-checkpoint-and-action-identity.test.ts` asserts both transport and response-body ambiguity paths. `scripts/verify-production.mjs` now guards both classifications.
- **Commits:** `e7cf459d1bf530a8ad6196c1448fe4afb689357c` (executor), `98d85c30446b640d471b3b21191e08e0db0b3b88` (test), `4dee0cf95e2b3407d7d64ef654c1caf61688ca87` (verifier).
- **Verification:** changes committed to `main`; source read-back and test/verifier presence checks are pending. Bun tests and runtime HTTP fault-injection were not executable in this session. No hosted Supabase, remote migration, or deployment was used.

- **Additional response-path hardening:** write redirects and responses whose bodies exceed the 2 MiB inspection limit are also recorded as `PROVIDER_OUTCOME_UNKNOWN`, because the executor cannot safely infer whether the external action was performed from an incomplete response. Regression and production-verifier guards cover both paths. Follow-up commits: `c541815eb0feac1b6704b39d0d4cddfca7ff176c` (executor), `e9497673e594b998afe516a4b93be112c321ce40` (test), `b3cbdcdeb4279fb183aa72c5737b8c3d32889830` (verifier).


## Canvas design continuation — 2026-11-18

- Implemented explicit True/False branch labels on the existing Flight Path edges. Labels remain visible when idle, use the established teal/rose branch palette, expose accessible names, and preserve any author-defined edge label alongside the branch identity.
- Extended `162-canvas-flight-path-design.test.ts` with source-contract assertions for both branch captions, accessible labels, and branch-specific label styling.
- Direct commits to `main`: `3a57649096d79d8cefc6d6b7575d646df7ee1f33` (branch-label UI) and `1b8a8bdb3d8999cb92bf636b87f38d0f2cc1bee1` (contract coverage).
- Runtime test execution and browser verification remain pending; source changes are not represented as runtime-verified.
- Remaining canvas design sequence: smart route/crossing behavior, richer execution-state treatment, keyboard/hover/selection polish, connection insertion affordances, connector inspection, and AI/tool/subflow attachment consistency. Keep saved workflow edge shape and execution semantics unchanged.

- Completed execution paths now receive a persistent teal completion treatment distinct from idle branch colors, while failures retain the failure red and skipped paths remain subdued/dashed. Source change: `9723db0c54aa4a723dfea42186fe9a6befa74484`. Runtime verification remains pending.

- Canvas interaction polish: workflow edges are now keyboard-focusable groups with accessible source/target/branch descriptions; Enter/Space toggles connection inspection, focus reveals the existing contextual controls, and selected/hover controls retain True/False identity. Commit: `e8a60ad9fe3e0c1562095aca4018a5b4eb29033c`. Contract coverage added in `162-canvas-flight-path-design.test.ts`; test execution remains pending.

- Added a connection-details inspector for idle edges so keyboard or pointer inspection remains useful before an execution exists. It reports source/target IDs and node types, branch/default route, and selected execution state; runtime payload inspection remains available when execution data exists. Commit: `b5d5f65502472d13e10d500055f98941b6f470fe`. Added contract assertions; execution pending.

- Adaptive Flight Path lane clearance implemented: short endpoint gaps use compact offsets and longer gaps receive up to 44 flow-pixel clearance, bounded to 18–44. This improves route spacing without changing edge records or execution semantics. Commits: `25b93fea` (geometry helper), `64c880ca` (edge integration). This is adaptive spacing, not full obstacle-avoiding/global crossing-minimization routing; that remains a separate outstanding design task. Contract coverage added; runtime execution pending.

- AI/tool attachment connector refinement implemented: attachment edges retain their distinct curved, dashed violet identity, now use a shared attachment token, gain visible endpoint markers, stronger selected-state emphasis and a wider interaction target. Main execution-path geometry remains separate. Commits: `6249cd62`, `3b844c9a`; contract tests: `8a5dcc8a`. Runtime/browser verification remains pending.


### Flight Path connector consistency fix — 2026-11-18

- Fixed a missing `CONNECTOR_ATTACHMENT` import in `flow-edge.tsx`, which was referenced by `AttachEdge` and could fail compilation.
- Unified the live drag-connection line with the shared Flight Path colour tokens, corner radius, and adaptive lane-offset helper; active edges and in-progress connections now use the same geometry policy.
- Extended the Flight Path contract test to assert the attachment-token import and shared drag-line tokens/helper. Source changes: `a0fd9d2d`, `260380bd`; contract test: `a34860d6`.
- Tests were authored but not executed in this environment. Obstacle-aware routing and global crossing minimization remain outstanding; no workflow schema or execution behavior changed.


### Obstruction-aware connector clearance — 2026-11-18

- Connector lane clearance now considers the current canvas node layout, excludes the edge endpoints, projects intervening node centres onto the endpoint corridor, and increases clearance when nearby nodes obstruct that corridor (bounded at 76 flow pixels).
- Both persisted Flight Path edges and the live drag-connection line use the same obstacle-aware helper, keeping the interaction preview consistent with the saved edge style.
- Contract assertions cover obstacle projection, bounded clearance, and both canvas integrations. Commits: `0635db91`, `71853aed`, `a3ef0cac`, `476304e4`.
- This is obstruction-aware clearance selection, not a full orthogonal path solver or global edge-crossing optimizer. Runtime tests/build/browser verification have not yet been run.


### 2026-11-19 — Sub-workflow cancellation failure visibility

- [x] Child cancellation on parent abort and child timeout now uses a shared idempotent helper; cancellation failures are no longer swallowed. Structured error logs retain parent ID, child ID, and reason.
- [x] Incomplete cancellation preserves the child execution ID and cancellation_pending status with retryable SUBWORKFLOW_CANCELLATION_INCOMPLETE diagnostics. Focused source-contract tests were added.
- Commits: 387dc738705fc3dbfc905a36fbdd32217562e372 (engine), bf053d61302d0354c328395faa6b5165ba5e4de6 (tests).
- Tests have not been executed. Runtime verification for database failures, worker loss, and concurrent cancellation remains open; Phase 2 cancellation/timeout propagation is not marked complete.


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


### Phase 3 implementation update — 2026-11-19 (Slice 56)

- [x] Exposed the existing shared multi-agent task board in Agent Playground run history. The API returns tasks only for root runs already visible to the caller, re-applies the organization scope, caps the result at 30 tasks per root run, and converts internal run identifiers to role labels and omits parent run ids from the response. The UI renders task title, details, status, owner and result as escaped text in a read-only panel. No second task store or human write path was introduced.
- Changed files: src/app/api/v1/ai/agent/runs/route.ts, src/components/agents/agent-playground-page.tsx, src/__tests__/190-agent-task-board-workspace.test.ts.
- Commits: 332a24a53025b570c527186e7db2934dc65c51c, ff38e80df7fcf3cad393fabd26beac45bce74e4d, ed50848932b24559d4b6bf4d4d64ceec3b8a9ad2.
- Verification: all three files were fetched back from main and source-level wiring checks passed. The new source-contract tests have not been executed. No typecheck, lint, build, browser E2E, database test, CI/CD runner, hosted migration or deployment was run. Runtime verification remains required; Phase 3 is not complete.


## LaylaFlow brand migration — 2026-11-21

The public product name is now **LaylaFlow**. This is a brand migration of the existing automation platform, not a new product or a replacement implementation.

- [x] Update customer-facing application metadata, auth pages, key interface copy, SDK naming and active documentation to LaylaFlow.
- [x] Rename the package/workspace to `laylaflow` and add a canonical `src/sdk/laylaflow-client.ts` entry point.
- [x] Add a generic `LAYLAFLOW_*` to legacy `LAYLAFLOW_*` environment bridge, including provider-specific AI pricing dimensions and sandbox/test settings; LaylaFlow values take precedence.
- [x] Publish LaylaFlow Prometheus process metrics alongside legacy LaylaFlow metric series.
- [x] Preserve existing workflow context markers, action idempotency identifiers, SDK legacy exports, export wire format and monitor state until compatibility migrations are planned.
- [x] Audit active runtime references and classify retained legacy identifiers: persisted execution context, action idempotency, webhook delivery headers, backup/export formats, AI catalog version identifiers, and old metric series remain stable for compatibility; customer-facing AI workflow prompts/errors now say LaylaFlow.
- [ ] Complete a repository-wide audit of remaining old-brand references, generated OpenAPI examples, docs and third-party connector fixtures; change only user-visible/new-write values with explicit compatibility coverage.
- [ ] Run Bun install with frozen lockfile, focused environment/metrics tests, lint, TypeScript, full unit suite, production build and runtime/database integration tests.
- [ ] Resolve CI failures before declaring the rebrand complete.
- [ ] After the domain is registered, configure Railway custom domain, HTTPS, canonical URL, OAuth callbacks, webhook URLs, email links and external allowlists.

The rename commits are on `main`. The latest CI run (44899483034, commit `00f44c529f3a74c2117b26d3021d26521db03396`) shows all three required jobs failed within about two seconds with `runner_id: 0`, no runner name, and zero steps. This indicates the jobs did not reach a runner or execute workflow commands; the underlying GitHub Actions allocation/account cause is not exposed by the connected API. No test, lint, typecheck, build, database integration, live Railway deployment or Supabase migration can be claimed from this run. Resolve runner availability/account limits, then rerun the full workflow. Treat this work as an in-progress rebrand, not a production release.


### LaylaFlow brand migration — compatibility pass 2 (2026-11-21)

- [x] Replaced remaining customer-facing LaylaFlow references in AI model-policy errors, embedding-policy errors, invoice-parser documentation and workflow cost-estimate comments.
- [x] Added canonical `x-laylaflow-*` event-delivery headers for event id, event type, delivery id and secret version. Legacy `x-laylaflow-*` headers are sent alongside them so existing customer webhook receivers continue working.
- [x] Extended event-delivery source-contract tests to require both header namespaces.
- [x] Added the LaylaFlow monitor state file to Docker build exclusions while retaining the legacy state filename exclusion.
- [x] Updated event-subscription, MCP, SDK, AI pricing and invoice-reconciliation documentation to show LaylaFlow names and explicit compatibility behaviour.
- [x] Kept immutable or persisted identifiers unchanged where changing them would break existing data: sub-workflow context markers, AI pricing/model catalog version IDs, backup format and default object prefix, local Supabase project ID, legacy SDK path, old metrics, and old webhook headers.
- [ ] Complete a full search over all repository files, including generated API schemas, sample payloads, and archived docs, and classify every remaining LaylaFlow reference.
- [ ] Execute focused tests, full Bun suite, lint, typecheck, production build, local PostgreSQL migrations/concurrency suite and browser runtime tests.
- [ ] Restore GitHub Actions runner execution. The latest source run `44900175922` on `5eb022b81c5a52676d8f63c49a46f8fa9bfc3153` failed all three required jobs before step execution: each has `runner_id: 0`, empty runner name and zero steps. This is not a source-test result; root cause is not exposed by the connected GitHub interface.
- [ ] Configure Railway staging and domain only after CI/runtime verification and explicit deployment approval.


### LaylaFlow brand migration — compatibility pass 3 (2026-11-21)

- [x] Updated remaining active AI governance UI copy and generated invoice-template/data-export filenames to LaylaFlow.
- [x] Updated Segment connection-test identity, Cloudinary multipart boundary, Git Sync user-agent/new commit-message prefix and default Git Sync instance label to LaylaFlow. Existing Git Sync JSON format `laylaflow-workflow` remains unchanged for repository import/export compatibility.
- [x] Added `LAYLAFLOW_HOSTNAME` as the preferred container startup override while retaining `LAYLAFLOW_HOSTNAME` as fallback.
- [x] Updated E2E organization labels and browser model-policy display text.
- [x] Corrected browser test fixtures to preserve the existing `laylaFlowCapabilities` API field and immutable model-catalog metadata version; these are compatibility/data identifiers, not customer-facing brand labels.
- [ ] Run browser tests and the complete production verifier to validate shell configuration, API fixtures, outbound connector behaviour and all source changes.
- [ ] Continue the repository-wide audit. Keep legacy webhook headers, action idempotency namespace, workflow export format, persisted sub-workflow markers, backup format/prefix, local Supabase project ID and AI catalog versions until a versioned compatibility migration is designed.
- [ ] Restore GitHub Actions runner allocation. Latest run `44900693213` for source commit `95247310f0b2a025bae8440f4247acd8b449d19b` again ended before any job step: quality, runtime-integration and database-integration each report `runner_id: 0`, empty runner name and zero steps. No code checks were executed.
