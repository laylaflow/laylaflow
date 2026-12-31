# AI agent reliability

Verified against the current code, not assumed. Already in place before this PR: durable orchestration nodes with fenced leases and checkpoints (`agent-orchestration-*`), a lease reconciler that returns expired safe runs to the queue and fences ambiguous provider calls as `provider_outcome_unknown` (started in `src/worker.ts`), the run sweep that closes interrupted runs and marks overdue proposals expired, org token budgets with reservations, loop guard, tool policy and proposal approval with payload hashes.

## What this PR adds: visibility of the failure modes above
Migration `20261231100000_agent_reliability_metrics.sql` adds the read-only `agent_reliability_metrics()` (service_role only). Gauges:
- `laylaflow_agent_runs_current{state}` queued / running / waiting_for_review / waiting_for_credentials
- `laylaflow_agent_runs_last_24h{outcome}` provider_outcome_unknown / failed
- `laylaflow_oldest_queued_agent_run_seconds`, `laylaflow_agent_expired_leases` (running with an expired lease: the reconciler should clear these; a persistent value means no worker is reconciling)
- `laylaflow_agent_runs_stale` (running more than 60 min), `laylaflow_agent_proposals_pending`, `laylaflow_agent_proposals_overdue` (past expiry but not yet marked), `laylaflow_ai_budget_reservations_stuck` (reserved more than 2 h)

Suggested alerts: expired_leases > 0 for 5 min; oldest_queued > 300 s; proposals_overdue > 0 for 30 min; budget_reservations_stuck > 0.
Rollback: `drop function public.agent_reliability_metrics();` (gauges are then skipped; the refresh tolerates a missing function).

## Not done
Not run against a real Postgres or real model providers. No new spend controls, approval flow or resume behaviour were changed because I only inspected the run sweep, reconciler wiring and schemas (not a line-by-line audit of spend controls, approvals or delegation), and found no defect there; failure-injection tests against real BullMQ/Postgres still need Docker on the user's machine.
