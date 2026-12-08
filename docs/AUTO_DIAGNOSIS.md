# Automatic failure diagnosis (opt-in)

Settings, Organization, General, "Automatic diagnosis" (owners and admins). Off by default.

When on, a failed or timed-out **root** execution is diagnosed by the same code as the "Diagnose" button
(`src/services/execution-diagnosis.ts`): redacted evidence, the organization's model policy, the daily AI token budget, a
validated answer, and a deliberately narrow repair diff (lower retries or raise timeouts on read-only HTTP calls only). The result is
saved as an incident (AI Operations page, execution page) marked `source: "auto"`.

**A person still reviews every repair; the sweep never approves or applies anything.** If the organization has another owner or admin,
that person must approve (the requester is the organization's owner).

Limits: 5 diagnoses per sweep (every 2 minutes), 10 per organization per day, failures from the last 6 hours that are at least a minute old,
never while the organization is paused (see EMERGENCY_STOP.md). Each execution is **claimed in `execution_diagnosis_attempts` before the model is
called**, so a crash, a restart or two workers cannot diagnose and pay for the same failure twice; a failed attempt is not retried (its outcome is
recorded in that table).

Privacy and cost: each diagnosis sends redacted run data to the AI provider and spends tokens; that is why it is opt-in.

Honest limits: the sweep runs in the dedicated worker process (`src/worker.ts`), so it only runs where a worker is deployed. It does not
notify anyone yet; incidents appear in the AI Operations list. Nothing has been run against a real failure with a real model.
