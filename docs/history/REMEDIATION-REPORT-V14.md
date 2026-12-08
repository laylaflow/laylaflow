# LaylaFlow v14 — Deep Production Remediation Report

## Scope
This release continues from v13 with a defect-driven production hardening pass and platform expansion work.

## Fixed in v14

### Workflow engine
- Router branch outputs are now honored by the DAG engine during initial execution and checkpoint replay.
- Sub-workflow nodes now execute as bounded child workflow executions inside the same project, with nesting limits, cancellation propagation, timeout handling and persisted child execution references.
- Execution node calls now pass the actual organization and project IDs into executors; this closes a previously silent runtime authorization/context propagation defect.
- Waiting human-approval executions can now be cancelled through the execution API.
- Human-approval resolution is restricted to organization owners/admins.

### Scheduling
- Invalid/inactive scheduled workflows are no longer left with a permanently-null `next_run_at`; they are rescheduled safely for the next cron occurrence.

### Credentials and connectors
- Custom-connector credential execution verifies the credential belongs to a project in the same organization.
- Custom-connector operation edits increment connector versions.
- Connector execution has bounded outbound request lifetimes.
- Twilio supports both legacy API-key and proper Basic Auth credential shapes.

### Conversations
- Added project/credential bindings for external conversations.
- Internal conversations remain local and immediately sent.
- SMS uses the real Twilio connector and email uses the real SendGrid connector.
- External messages remain `queued` until the provider operation succeeds and become `failed` with a stable error code on provider failure.
- Unsupported external channels fail explicitly instead of being falsely reported as delivered.
- The Conversations workspace now exposes real channel/project/credential controls.

### Automation Platform workspace
- Template installation uses a user-selected real project rather than silently choosing the first project.
- Custom connectors can be published, disabled/enabled, and deleted from the real workspace UI.
- Connector marketplace rendering now consumes the live integration registry from application state rather than a hardcoded connector count.
- Schedule management UI can pause/resume and delete persisted schedules.

### Production verification
- Updated the production verification boundary to cover the new workflow, connector, conversation and deployment invariants.

## Verification performed on the exact packaged source

- Production static verification: PASS
- Extended production invariants: PASS
- Final release invariants: PASS
- TypeScript/TSX transpilation: PASS — 207 files
- Full `tsc --noEmit` project diagnostics: no remaining project-level semantic errors after filtering sandbox-only missing dependency/type-definition diagnostics
- JavaScript/MJS syntax checks: PASS
- Shell syntax checks: PASS
- Archive integrity: PASS

## Environmental release gate

The following must still be executed in the real dependency/infrastructure environment before public launch certification:

```bash
bun install --frozen-lockfile
bun run lint
bun run typecheck
bun test
bun run build
```

Then execute against the real Supabase/Redis/provider environment:
- all migrations
- RLS/authorization tests
- BullMQ worker processing
- OAuth authorization/token refresh
- webhook ingress and idempotency
- connector smoke tests
- conversation delivery tests
- browser E2E
- deployment startup/readiness/recovery

No source-level defect found during this remediation pass is intentionally marked as an accepted partial fix.
