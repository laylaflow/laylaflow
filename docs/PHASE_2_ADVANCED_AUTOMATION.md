# Phase 2 — Advanced automation expansion

**Status:** Implementation active at the owner's direction; formal exit gate remains open. Phase 1 certification is still open, and this continuation does not claim that Phase 1 or Phase 2 is accepted.  
**Scope:** Extend the existing LaylaFlow automation engine. Do not create another workflow engine, scheduler, queue, worker pool, or integration framework.

## Existing foundations to preserve

- `src/services/execution-engine.ts`
- `src/services/queue-manager.ts`
- `src/services/execution-worker.ts`
- `src/services/dag-validator.ts`
- `src/services/workflow-template.ts`
- `src/services/integration-manager.ts`
- `src/services/connector-sdk.ts`

## Work packages

### 2.1 Baseline and gap inventory
- [ ] Map current node types, DAG semantics, triggers, schedules, wait/resume, subworkflow behavior, queue routing, retries, cancellation, and worker recovery.
- [ ] Identify exact missing behaviors and existing test gaps before implementation.
- [ ] Record compatibility constraints and affected migrations/API contracts.

### 2.2 Orchestration semantics
- [x] Define deterministic bounded fan-out/fan-in for independent pure nodes (`formula`, `condition`, `merge`): a contiguous ready wave starts atomically under one worker lease, executes with a configurable concurrency ceiling (default 4, maximum 8), and commits checkpoints in lexical node-ID order. Namespaced outputs are retained; collisions in flattened convenience keys use the same stable order. Context-mutating nodes and every provider/action, wait, approval, loop, and sub-workflow remain sequential.
- [x] Ensure cancellation and timeout propagate through persisted descendants using an atomic, depth-bounded database tree transition. In-flight nodes are marked outcome-unknown; waiting nodes close as not-started. Worker processes abort local work after the database commit, and periodic reconciliation retries timeout/cancelled roots and catches late child inserts.
- [x] Extend stale-worker recovery so uncommitted pure-node checkpoints (including sequential context transforms) are safely recomputed under the replacement lease, persisted sub-workflow children are reattached, and any mixed wave containing a provider/action node fails closed as outcome-unknown.
- [ ] Persist wait states and resume tokens/checkpoints so worker restarts do not lose progress.
- [ ] Make retries idempotent and prevent duplicate external side effects.
- [ ] Preserve execution trace, inputs/outputs, branch decisions, and errors for inspection.
- [x] Make success/failure node checkpoint writes atomic with their parent execution context/status updates; lock and validate the worker lease first, and roll back both writes if the parent update fails. A disposable PostgreSQL rollback regression is registered; execution remains pending.

### 2.3 Scheduling and triggers
- [ ] Verify durable schedule persistence and enqueue semantics.
- [ ] Handle timezone and daylight-saving transitions explicitly.
- [x] Correct cron field stepping for numeric-base expressions such as `5/10`; reject malformed slash syntax; apply standard cron OR semantics when both day-of-month and day-of-week are restricted; construct the timezone formatter once per search rather than once per scanned minute, and force the `h23` hour cycle so midnight is represented as `00` rather than `24`. Regression cases are authored in `src/__tests__/166-schedule-policies.test.ts`; execution remains pending.
- [ ] Define missed-run, overlap, catch-up, pause, edit, and deletion policies.
- [ ] Deduplicate trigger events and prove exactly-once effects are approximated through durable idempotency keys.
- [ ] Test webhook authentication, replay protection, and invalid payload handling.

### 2.4 Queue and worker reliability
- [ ] Define per-organization fairness and concurrency ceilings.
- [ ] Implement/verify backpressure, queue saturation behavior, poison-job handling, and dead-letter visibility using the existing queue manager.
- [ ] Verify lease fencing, heartbeat loss, graceful shutdown, restart recovery, and stale-job reclamation.
- [ ] Verify bounded retry with jitter and explicit terminal failure states.
- [x] Expose actionable operational diagnostics without leaking secrets or payloads through the existing queue-diagnostics and dead-letter APIs; the UI surface is now wired into Execution History. Runtime and browser verification remain pending.

### 2.5 Reusable workflow components
- [ ] Define component input/output schemas, validation, versioning, and compatibility rules.
- [ ] Extend existing workflow templates/node abstractions rather than creating a second component catalog.
- [ ] Verify version pinning, safe upgrades, rollback, and missing/deprecated component behavior.
- [ ] Add UI affordances only where the API/service behavior is implemented and tested.

### 2.6 Integration lifecycle
- [ ] Verify OAuth connect, refresh, revoke, reconnect, and credential isolation.
- [ ] Verify webhook create/update/delete, signature validation, replay defense, and delivery retries.
- [ ] Verify pagination, provider rate limits, transient/permanent error normalization, and idempotency.
- [ ] Harden existing connector SDK contracts and integration manager paths where tests demonstrate gaps.

### 2.7 Diagnostics and user-facing verification
- [ ] Provide actionable workflow validation and failure diagnostics linked to execution/node history.
- [ ] Verify UI state matches persisted backend state through refresh and multi-user access.
- [ ] Add browser tests for workflow creation, branching, waits, retries, cancellation, and recovery.
- [x] Add authenticated browser E2E coverage for Canvas-triggered parallel formula fan-out, persisted sibling outputs, the Execution History fan-out summary, and cancellation of a durable waiting node. The browser scenario is committed but has not been executed in this environment.
- [x] Add a queue/worker health and dead-letter UI surface to the existing Execution History workspace, backed by the existing organization-scoped diagnostics APIs. Source-level tests are authored; test execution and browser verification remain pending.

## Required verification
- [ ] Unit tests for orchestration and scheduling semantics.
- [ ] Disposable database tests for durable schedules, waits, leases, and recovery.
- [ ] Queue integration tests for concurrency, fairness, backpressure, retries, and worker restart.
- [ ] Provider/connector contract tests with deterministic fixtures.
- [ ] Authenticated browser tests covering successful and failed workflows.
- [ ] Security tests for cross-tenant scheduling, webhook spoofing, credential leakage, and unauthorized workflow access.

## Exit criteria
Phase 2 is complete only when all implemented orchestration behaviors pass deterministic tests and local/disposable runtime integration tests, including cancellation, retries, duplicate events, nested workflows, worker loss, and recovery. Update `docs/IMPLEMENTATION_STATUS.md` and `docs/REMAINING_WORK_ALL_PHASES.md` with commit SHA and actual CI evidence before starting Phase 3.

## Explicit exclusions
No duplicate execution engine, queue, scheduler, connector framework, unrelated dashboard, or hosted Supabase setup during this phase.
