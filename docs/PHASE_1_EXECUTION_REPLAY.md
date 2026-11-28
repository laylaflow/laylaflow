# Phase 1 — Recorded execution replay and step inspection

## Implementation

- Extended the existing node-by-node execution inspector; it navigates the persisted node-execution timeline and reads the recorded input, output, error, status, duration and retry counters.
- Successful condition/router outputs are shown as the recorded branch decision. Inspection does not re-evaluate the condition.
- Added durable skip explanations. Branches not selected by a condition/router record the source node, selected branch, skipped edge handle and a human-readable reason in the skipped node checkpoint. The disposable PostgreSQL integration test now exercises successful persistence and rejects a wrong worker lease.
- The skip explanation is written inside the existing lease-fenced database checkpoint transaction. A stale worker cannot append a misleading skipped-step reason after losing its lease.
- Downstream nodes skipped because an upstream node was skipped record the upstream node ID and reason.
- Existing interrupted-node error codes/messages and retry-attempt rows remain visible in the timeline. Provider-outcome-unknown states remain errors requiring reconciliation; they are not automatically replayed.
- The existing **Replay snapshot** action remains a separate explicit operation that creates a new execution. The recorded step navigator does not call it or execute nodes.

## Files changed

- `src/services/execution-engine.ts`
- `src/components/executions/execution-detail-page.tsx`
- `src/app/api/v1/executions/[id]/route.ts`
- `src/lib/store.ts`
- `src/lib/types.ts`
- `supabase/migrations/0054_explainable_execution_checkpoints.sql`
- `src/__tests__/66-recorded-execution-replay.test.ts`
- `supabase/tests/0046_stale_execution_recovery.sql` (extended lease-fenced PostgreSQL integration coverage)

## Verification

- Added contract tests for lease-fenced skip-reason persistence, recorded branch inspection, and separation between read-only inspection and new execution replay.
- The migration must be applied to the target Supabase database before the new skip-reason RPC signature is available.
- CI/runtime status is reported separately after the commit. No live database migration or production deployment is performed by this change.

- Execution retry/replay lineage is returned by the authorized execution detail API and shown in the inspector with a direct way to open the source run.
- In-flight interruption and ambiguous provider outcomes are called out explicitly. The inspector tells operators to reconcile before starting another execution; it does not auto-retry.
