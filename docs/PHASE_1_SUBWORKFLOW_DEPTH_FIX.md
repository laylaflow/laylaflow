# Phase 1 — Subworkflow nesting-depth propagation fix

**Date:** 2026-11-06

## Defect

Child executions stored `__flowpilot_subflow_depth` inside their `trigger_data`. The execution engine initialized node context with `{ triggerData }`, while `executeSubWorkflow` reads the reserved marker from the context root. As a result, each nested child could be interpreted as depth zero and the configured maximum nesting depth was not reliably enforced.

## Change

- Promote the reserved depth marker from child `triggerData` into the root execution context when a new execution context is initialized.
- Treat `__flowpilot_subflow_depth` as an internal control field: manual, webhook, schedule, and API-triggered executions have any caller-supplied copy removed before persistence or queue routing.
- Accept the marker only for `sub_workflow` child executions, require a safe integer from 1 through the configured maximum, and default legacy child payloads with a missing marker to depth 1. Invalid internal values fail closed rather than being clamped into a runnable queue lane.
- Preserve the marker when resuming from a persisted context that predates the marker.
- Add a regression assertion covering the handoff between trigger data, execution context, and the subworkflow depth guard.
- Keep the existing queue lanes and maximum depth; no new execution or queue subsystem was introduced.

## Files changed

- `src/services/execution-engine.ts`
- `src/services/execution-queue-routing.ts`
- `src/__tests__/65-subworkflow-queue-routing.test.ts`
- `docs/PHASE_1_SUBWORKFLOW_DEPTH_FIX.md`

## Verification

- Pending: CI for the implementation commit on `main`.
- Existing depth-lane routing tests remain part of the full Bun test suite.
- Local runtime E2E now exercises a three-level nested child chain through the depth-specific worker queues and verifies that a fourth nested level fails. Hosted multi-user and production smoke tests remain deferred until all five development phases are complete and the user creates the Supabase account/project.

## Remaining limitation

This fix closes the context propagation defect. Remaining local runtime verification: concurrent nested parents, parent-to-child cancellation, interrupted child execution, and worker restart/recovery. The depth-three success and depth-four rejection paths are covered by the local runtime E2E gate.
