# Virtual Office tasks

Before this there was no task entity: the office had runs, desks and desk notes only.

**Model** (`virtual_office_tasks`, `virtual_office_task_events`, migration `20261231110000`): title, description, acceptance criteria, priority, deadline, owner (creator), assignee (an active AI employee of the same organization), status, blocked reason, escalation (time and reason), linked run, result summary, up to 20 artifacts, and an event row for every change. Service-role only. Rollback: drop both tables.

**Statuses**: todo, accepted, in_progress, blocked, awaiting_approval, completed, failed, cancelled. Allowed moves are in `office-task-rules.ts` (`TASK_TRANSITIONS`); completed and cancelled are final; failed can be retried. Blocking, failing and cancelling need a reason; completing needs a result summary.

**Concurrency**: every change is an update conditional on the status the caller read, so two simultaneous actions cannot both win (the loser gets 409).

**Reassignment**: a task that was accepted or in progress returns to `todo` for the new assignee. Offboarded or foreign-org employees cannot be assigned.

**Execution records**: `link_run` attaches a run from this organization. A linked, unfinished task follows the run (running → in progress, waiting approval → awaiting approval, completed → completed with the run's summary, failed or rejected → failed with the run's error). A human decision (blocked, cancelled) is never overridden. Each automatic move writes a `run_sync` event.

**Artifacts**: plain text, https links without credentials, or a reference to a run in this organization.

**API**: `GET/POST /api/v1/virtual-office/tasks`, `GET/PATCH /api/v1/virtual-office/tasks/{taskId}` (actions: accept, start, block, unblock, request_approval, return_to_work, complete, fail, retry, cancel, assign, escalate, attach_artifact, link_run, edit). Viewers read; members, admins and owners change.

**Workspace**: Virtual Office → **Tasks** tab: counts (active, blocked, awaiting approval, overdue, escalated, failed, completed), status filter, create form, per-task actions, reassign, escalate, attach artifact, linked run status and history.

## Not done
- Nothing creates a task or links a run automatically yet: a person links a run to a task. Workflows and agents do not yet open tasks themselves.
- Tasks do not notify assignees or owners when they become overdue or escalated, and there is no scheduled overdue sweep (overdue is computed when viewing).
- Run status is reconciled when tasks are read, not pushed in real time.
- SQL not executed against a real Postgres (tests use an in-memory fake). UI not screenshotted (no browser on this plan).
