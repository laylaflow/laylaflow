# Disaster recovery

What can fail, what is lost, how to get back, and how to prove it works. Targets below are proposals. Nothing here has been measured on a real incident or a real restore, and no target should be reported as achieved until a drill (last section) has been run and its result written down.

## What lives where

| Data | Where | Lost if | Recovery source |
|---|---|---|---|
| Accounts, workflows, executions, approvals, audit chain, knowledge base, office state | Supabase Postgres (project `bagnustifvkbaodoxesn`, eu-west-1) | Database corrupted, deleted or the project is lost | Supabase backups or point in time recovery (plan dependent, see owner actions) |
| Stored credentials and sealed data | Same database, encrypted | Either encryption key is lost | Nothing. Without the keys the data is unreadable by design |
| `CREDENTIAL_ENCRYPTION_KEY`, `DATA_ENCRYPTION_KEY` | Render environment variables | Both the host settings and every copy are lost | Your own offline copy (owner action) |
| Queue state | Render Key Value (Redis), `noeviction` | Redis restarts or is deleted | Rebuilt from the database: queued runs are republished by the recovery sweeps, nothing is lost that was already saved |
| Workflow exports | Optional nightly export to S3 or GitHub (`BACKUP_ENABLED`, off by default) | Not enabled | Only covers workflow definitions, not runs, credentials or approvals. It is a convenience copy, not a backup of the database |
| Source code and migrations | GitHub `jyinka66/laylaflow` | Repo deleted | Any clone, plus GitHub itself |

## Failure scenarios

**Web or worker process dies.** Render restarts it. In-flight runs are recovered by the stale-run sweeps: an interrupted thinking step resumes automatically (up to 3 times), a step that already reached an outside app waits for a person. Expect up to about 4 minutes of delay after a hard kill. Proposed target: runs resume within 10 minutes.

**Redis lost or restarted.** The worker reconnects on its own. Jobs that were only in Redis are republished from the database by the sweeps. Check `LaylaFlowQueueBacklog` and `LaylaFlowStuckExecutions` (see OBSERVABILITY.md). Proposed target: queue back to normal within 15 minutes of Redis returning.

**Bad deploy.** With the Blueprint, deploys wait for CI and the health check on `/api/v1/live` stops a broken release from taking traffic. Roll back by redeploying the previous commit from the Render dashboard. A migration cannot be rolled back by redeploying: every migration file in this repo carries its own rollback note, and the newest ones are written to be additive first.

**Database damaged or data deleted by mistake.** Restore from the newest good point (below). After restoring, expect that runs and approvals created after that point are gone and external actions taken after that point may have happened without a record. Check the external write ledger (migration 0238) and the audit chain for the gap before re-running anything.

**Encryption key lost.** Stored credentials cannot be decrypted. Users must reconnect their apps. Treat the keys as the most valuable secret in the system.

**Supabase region unavailable.** There is one database in one region. Recovery depends on the provider. Proposed target: accept this risk for now and write down the date you decide otherwise.

## Workflow export backups (nightly worker sweep)

This is an **export of workflow definitions**, one file per organization. It is not a database backup: it holds no runs, credentials, approvals, agent memory or audit history. Use it to recover a deleted or overwritten workflow. For anything else restore the database (below).

Hardening (PR 7, verified in code and tests; the drill below ran on a real Postgres 16):
- Every upload has a timeout and is retried with backoff (`BACKUP_HTTP_TIMEOUT_MS`, `BACKUP_MAX_ATTEMPTS`, `BACKUP_RETRY_BASE_MS`). A 4xx answer is not retried.
- S3 objects are requested with server-side encryption (`AES256`) and **read back and compared** with what was sent before an organization counts as backed up (`BACKUP_VERIFY_AFTER_WRITE=false` turns the read-back off).
- Files are format version 2: each workflow carries its project id, and the file carries a sha256 checksum. A damaged or edited file fails verification. Version 1 files still verify for structure but cannot detect damage and need `--project` to restore.
- Optional client-side encryption: set `BACKUP_ENCRYPTION_KEY` (32 random bytes, base64 or hex, for example `openssl rand -base64 32`). Each file is AES-256-GCM; the file names the key by fingerprint, not the key. **If the key is lost the encrypted backups are unreadable. Keep a copy outside the server (password manager or printed in a safe).** A set-but-invalid key makes the run fail loudly instead of writing plaintext.
- Each run is recorded in `backup_runs` (migration `20261231120000`). The web process exposes `laylaflow_backup_last_success_age_seconds`, `laylaflow_backup_last_run_age_seconds`, `laylaflow_backup_last_run_failed_orgs`, `laylaflow_backup_last_run_encrypted`, `laylaflow_backup_runs_last_7d`. Suggested alerts: last_success_age > 129600 (36 h), last_run_failed_orgs > 0, runs_last_7d < 6.
- The worker also logs `alert: "backup_failed"` at error level when any organization failed.

### Restore a workflow export
```
# verify only (always safe), dry run:
BACKUP_ENCRYPTION_KEY=... bun scripts/restore-workflow-backup.ts <file>
# restore missing workflows (created INACTIVE):
... <file> --apply
# also replace workflows that exist (keeps a higher version number):
... <file> --apply --overwrite
# old version 1 file: name the project
... <file> --apply --project <project-id>
```
Without `RESTORE_DATABASE_URL` it uses the app's Supabase credentials; with it, a plain Postgres (for a drill or a scratch copy). The target project must belong to the organization named in the file, a workflow id that lives under another organization is never touched, and nothing is written without `--apply`.

## Proposed targets

| Target | Proposal | Depends on |
|---|---|---|
| Recovery point (data you can lose) | 24 hours with daily backups, minutes with point in time recovery | Supabase plan |
| Recovery time (database restored and app serving) | 4 hours | A rehearsed procedure |
| Worker recovery | Interrupted runs resume within 10 minutes | Worker running on Render |

## Encrypted PostgreSQL backup for a self-hosted VPS

The repository includes `scripts/backup-db.sh` for a database-level backup independent of the workflow-export sweep. It streams `pg_dump` directly into `age`; plaintext database archives are never written to the backup directory.

1. Install PostgreSQL client tools, `age`, `flock`, `sha256sum` and Node.js 22 on the VPS.
2. Generate an age key pair with `age-keygen -o /etc/laylaflow/backup-identity.txt`. Store the private identity offline as well; set only the printed public recipient in `BACKUP_AGE_RECIPIENT`.
3. Put `BACKUP_DATABASE_URL`, `BACKUP_AGE_RECIPIENT`, `DB_BACKUP_DIR` and `DB_BACKUP_RETENTION_DAYS` in a root-readable environment file outside the repository (for example `/etc/laylaflow/backup.env`, mode 0600).
4. Run `bash scripts/backup-db.sh` once manually and verify the resulting `.dump.age.sha256` file with `sha256sum -c`.
5. Add a cron entry (adjust the repository path and log path):

```cron
0 2 * * * set -a; . /etc/laylaflow/backup.env; set +a; cd /opt/laylaflow && bash scripts/backup-db.sh >> /var/log/laylaflow-db-backup.log 2>&1
```

The script uses a non-blocking file lock, writes encrypted archives atomically, verifies the checksum, and prunes only expired database-backup files after a successful new backup. It does not include PostgreSQL cluster-global roles; manage those separately on self-hosted installations.

**Restore command (restore into a new database first):**

```bash
export PGPASSFILE=/etc/laylaflow/restore.pgpass   # chmod 0600; standard host:port:database:user:password format
age --decrypt --identity /etc/laylaflow/backup-identity.txt /var/backups/laylaflow/laylaflow-db-YYYYMMDDTHHMMSSZ.dump.age \
  | pg_restore --exit-on-error --clean --if-exists --dbname='postgresql://restore_user@db-host:5432/laylaflow?sslmode=require' -
```

Keep the private age identity separate from the backup host. A backup without its matching identity cannot be restored.

## Restore procedure (database)

Never restore over production first. Restore into a new project, check it, then switch.

1. Stop writes: in Render, suspend the worker, then the web service.
2. In Supabase, restore the chosen backup or point in time into a new project (or use the dashboard restore if you accept in place).
3. Check the migration list matches the repo, by name. The Supabase tool list of applied migrations and the files in `supabase/migrations` should agree, except for retired legacy office migrations (0156 to 0190) that exist only in production.
4. Check row counts of `organizations`, `workflows`, `executions`, `audit_logs`, `knowledge_base` against what you expect.
5. Point `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` at the new project. The `NEXT_PUBLIC_*` values are baked in at build time, so the web service must be rebuilt, not just restarted.
6. Resume the worker, then the web service. Watch `/api/v1/health` and the gauges.
7. Review the gap: executions, approvals and external writes between the restore point and the incident.

## Restore drill (run quarterly, and once before relying on any target)

Use a throwaway Supabase project. Do not touch production data.

1. Create a new empty Supabase project.
2. Apply every migration in `supabase/migrations` in order and time it: `REPLAY_DATABASE_URL=<empty scratch db> bash scripts/migration-replay.sh`. It refuses to run on a database that already has tables.
3. Restore a recent backup into it if your plan allows, and time that too.
4. Start the app locally or on a temporary Render service against it, sign in, open an office, run one workflow.
5. Write down: date, how long each step took, what broke, what you changed in this document. Only then call a target achieved, and only for the steps you timed.

## Drill log

### 2026-12-12: rebuild from the migration files (partial drill, run by Claude, not a backup restore)

What was done: all migration files applied, in order, to an empty local Postgres 16 with small stand-ins for Supabase's `auth` and `storage` schemas and with pgvector replaced by plain arrays (pgvector is not installed in that sandbox). Then the rebuilt schema was compared with production.

| Step | Result |
|---|---|
| Apply every migration to an empty database | 239 of 239 applied, no errors, 7 seconds locally. On a real Supabase project expect longer (network, extensions); not timed there |
| Tables | 127 rebuilt, the same 127 as production, row-level security on for all |
| Functions | All but two rebuilt. `rls_auto_enable` is a Supabase platform helper (expected). `trip_workflow_circuit_breaker` was in production only |
| Columns | All 127 tables identical except: `knowledge_base` and `agent_memories` (vector stand-in, expected), and three leftover columns in production from the retired Office schema that no current code uses (`agent_runs.office_role_id`, `agent_action_proposals.escalated_at` and `.escalation_outcome`) |

Found and fixed: production had a migration, `0239_workflow_circuit_breaker`, whose file was never committed. A database rebuilt from the repo would have lacked the workflow circuit breaker columns and function. The file is now in the repo as `supabase/migrations/0248_workflow_circuit_breaker.sql` (production recorded it as 0239, which the repo already used for another file), idempotent, and after adding it the `workflows` table matches production exactly.

Not done, and so not claimed:
- No backup was restored. This session cannot see the Supabase backup settings (owner action 1 below).
- The app was not started against the rebuilt database, and no workflow was run on it (drill steps 4 and 5).
- The pgvector columns, indexes and similarity functions were not exercised.
- No recovery time was measured. Seven seconds covers only the schema rebuild, not restoring data, rebuilding the web service with new `NEXT_PUBLIC_*` values, or any human steps.

### 2027-01-01: workflow-export restore on a real Postgres 16 (run by Claude; local scratch server, not production)
Setup: all migrations replayed with `scripts/migration-replay.sh` (153 public tables, 7.7 s), two organizations, three workflows. An encrypted version 2 backup of organization 1 was built from the real rows.

| Step | Result |
|---|---|
| Wrong key | Refused; names the fingerprint of the key the file needs |
| File with one ciphertext byte changed | Refused: "changed or damaged"; nothing read |
| Disaster: one workflow deleted, another's definition emptied | Done |
| Dry run | Verified the file; reported 1 create, 1 exists; no rows changed |
| `--apply` | Deleted workflow restored, **inactive**; the damaged one left alone |
| `--apply --overwrite` | Definition restored from the file; version raised 3 → 4; the other organization's workflow untouched |

Defects the drill and tests found in this work before merge: the checksum failed on real rows because database timestamps are Date objects (fixed: the checksum hashes what JSON stores); the restore script crashed without Supabase settings because of a static import (fixed: the Supabase store is loaded only when needed).

**Not shown by this drill:** the nightly upload to a real S3 bucket or GitHub (no provider access from the sandbox; covered by mocked-request tests only), restoring through the Supabase API, and restoring the database itself (the Dec 12 drill above covers schema rebuild only). **Measured RTO/RPO for a full production restore is still unknown.**

### Compare with production

To check that a rebuilt database matches production, run this on both and diff the output (`scripts/migration-replay.sh` prints the same list at the end):

```sql
select table_name || ' ' || left(md5(cols), 6)
from (select table_name,
             string_agg(column_name || ':' || data_type || ':' || is_nullable, ',' order by column_name) as cols
      from information_schema.columns where table_schema = 'public' group by table_name) t
order by table_name;
```

## Alerting: what exists and what does not

- Nothing currently pages a person. The scheduled GitHub health probe (`.github/workflows/production-monitoring.yml`) is switched off, and the Prometheus alert rules in `docs/OBSERVABILITY.md` have no scraper pointed at them.
- `render.yaml` sets the health check to `/api/v1/live`, so Render itself stops routing to an instance that fails it, but it does not tell anyone.
- The web service is on Render's free plan, which sleeps after about 15 minutes without traffic. A probe every 5 minutes also keeps it awake; without one, the first visitor after a quiet spell waits for a cold start.

Cheapest real setup (owner actions, about 15 minutes, free):
1. Render dashboard, workspace Notifications: turn on email or Slack for failed deploys and for service-unhealthy events.
2. An external uptime monitor (UptimeRobot or Better Stack, free tier) on `https://laylaflow.onrender.com/api/v1/health` every 5 minutes, alerting to your email or phone. Use `/api/v1/health` rather than `/live`: it also checks the database.
3. Only then consider re-enabling the GitHub probe, and only with a slower schedule: the old 5-minute schedule used up the free Actions minutes.

## Owner actions (these need you, not code)

1. Supabase dashboard, Database, Backups: write down whether daily backups are on, how many days are kept, and whether point in time recovery is enabled. Update the recovery point row above with the real answer.
2. Keep an offline copy of `CREDENTIAL_ENCRYPTION_KEY` and `DATA_ENCRYPTION_KEY` in a password manager that is not Render.
3. Decide whether to turn on `BACKUP_ENABLED` with an S3 bucket for the workflow export. It helps users recover a deleted workflow, it does not replace database backups.
4. Run the drill once and record the result here.
5. Enable leaked password protection in Supabase Auth, Password security.

## Credit notes (refunds)

Refunds are separate, numbered records (`LF-CN-YYYY-NNNNNN`) in `billing_credit_notes`, never edits to a receipt. They are issued by a platform operator after the refund was made at the payment provider: `POST /api/v1/billing/payments/{id}/credit-notes` with `{ refundRef, amountMinor, reason? }`. Repeating a `refundRef` returns the same note; the notes for one payment can never add up to more than was paid. Owners and admins read them at `GET /api/v1/billing/credit-notes/{id}`. Credit notes are also created automatically from confirmed provider refund events: Stripe `charge.refunded` and Paystack `refund.processed`. The refund is matched to its receipt by the provider payment reference (Stripe payment intent or charge id, saved in `billing_payment_refs` when the payment is recorded; Paystack transaction reference), falling back to `metadata.invoice_id` (the receipt number). Idempotency is per (provider, refund id), so a retried webhook never creates a second note; partial refunds issue one note each, and a refund that would exceed the amount paid is skipped and logged. Owner action: subscribe the Stripe webhook endpoint to `charge.refunded` in the Stripe dashboard (Paystack sends `refund.processed` to the existing webhook URL). Not handled: Flutterwave and M-Pesa refunds (issue those by hand with the endpoint above), and Paystack refund events that carry no refund id. The Paystack `refund.processed` payload shape was built from its documentation and has not been seen live; check the first real refund. The ledger tables are insert-only for the service role (privileges revoked in `20261214220000_billing_ledger_append_only.sql`); rows are written only by the `record_billing_payment` and `issue_billing_credit_note` functions.
