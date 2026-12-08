# Emergency stop (organization-wide pause)

Owners and admins can stop all automation for their organization: Settings, Organization, General, "Emergency stop".

- **Pause** sets `organizations.automation_paused_at`. The database function `claim_execution` (migration 0244) then refuses every claim for that organization, fresh or stale-lease recovery, so no worker starts or resumes a run. Pending runs stay pending. The direct agent endpoint (`/api/v1/ai/agent/run`) and virtual-office desk agents refuse too.
- **Cancel active runs** (on by default) also cancels root runs that are pending, running, waiting or interrupted, with their sub-runs. It handles 200 per request; press Pause again if the response says some remain.
- **Resume** clears the flag. Runs that were left pending start again, oldest first.
- API: `GET`, `POST {reason?, cancelActive?}`, `DELETE` on `/api/v1/organizations/{id}/automation-pause`. Session users with the owner or admin role only; API tokens have no access. Each change is written to the audit log.
- Not covered: a run already executing inside a worker is stopped by cancelling it (the cancel path aborts it at the next lease check), not by the flag alone.
- Rollback: see the header of the migration file.
