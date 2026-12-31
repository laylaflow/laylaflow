# Durable WhatsApp and error-trigger delivery

Describes what `main` does today (migration `20261222154118_internal_workflow_deliveries`, `src/services/workflow-trigger-delivery.ts`). Verified by `workflow-trigger-delivery.test.ts` and the disposable-database scripts; never run against a live Meta account.

## Guarantee: at least once to the workflow engine, exactly once per workflow in effect
1. **Accept.** A WhatsApp webhook (after its Meta signature check) or a failed execution is first written to `workflow_trigger_events` with a stable `(event_type, source_event_id)`. A duplicate webhook delivery hits the unique key and creates nothing new.
2. **Discover.** The sweeper claims events under a lease and pages through the organization's active workflows (500 per page, cursor persisted with `record_workflow_trigger_discovery_page`, so a crash resumes from the last page, not from the start). One row per matching workflow is written to `workflow_trigger_deliveries`, unique on `(trigger_event_id, workflow_id)`.
3. **Deliver.** Each delivery is claimed under a lease (120 s), started through `startExecution` with the stable idempotency key `workflow-trigger:<event id>:<workflow id>`, and settled `delivered` or `failed`. A worker that loses its lease cannot settle (stale-worker check).
4. **Retry.** Failed deliveries retry with exponential backoff (5 s doubling, capped at 1 h) with ±20 % jitter, up to 8 attempts, then become `dead`. Event discovery retries the same way. An operator can replay a `dead` delivery from the Virtual Office deliveries tab; the idempotency key keeps a replay from duplicating a run that had in fact started.
5. **Recover.** Failed executions from the last 7 days that have no persisted error event are re-offered on every sweep, so an error event lost between "execution failed" and "event written" is recovered after a restart.

A crash between starting a run and recording `delivered` leads to a retry; the idempotency key then returns the existing run rather than starting another.

## Error-trigger loop protection
Executions started by an error trigger (`triggered_by = 'error'`) never produce further error events, and the failed workflow itself is skipped as a recipient. The failed execution id travels in the trigger data (`failedExecutionId`) for correlation.

## Observability
- Counters: `laylaflow_workflow_trigger_events_persisted_total`, `…_discovery_pages_total`, `…_discovery_failures_total`, `…_delivery_attempts_total{outcome}`.
- Gauges (database-sourced, identical on every replica): `laylaflow_workflow_trigger_deliveries_current{state=pending|delivering|retrying|dead}`, `laylaflow_workflow_trigger_deliveries_last_hour{outcome=delivered}`, `laylaflow_oldest_due_workflow_trigger_delivery_seconds`, `laylaflow_workflow_trigger_events_undiscovered`. Alert on a growing `dead` count or a large oldest-due age.
- Per-workflow status and failure reasons: Virtual Office → trigger deliveries tab.

## Known limits
- A permanently invalid workflow start (idempotency conflict) is marked non-retryable; other failures retry the full 8 attempts.
- Concurrency per sweep is bounded (50 deliveries claimed per 5 s tick), so a very large burst drains over time rather than all at once.
