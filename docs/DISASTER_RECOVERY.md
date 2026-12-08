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
2. Apply every migration in `supabase/migrations` in order. Time how long it takes.
3. Restore a recent backup into it if your plan allows, and time that too.
4. Start the app locally or on a temporary Render service against it, sign in, open an office, run one workflow.
5. Write down: date, how long each step took, what broke, what you changed in this document. Only then call a target achieved, and only for the steps you timed.

## Owner actions (these need you, not code)

1. Supabase dashboard, Database, Backups: write down whether daily backups are on, how many days are kept, and whether point in time recovery is enabled. Update the recovery point row above with the real answer.
2. Keep an offline copy of `CREDENTIAL_ENCRYPTION_KEY` and `DATA_ENCRYPTION_KEY` in a password manager that is not Render.
3. Decide whether to turn on `BACKUP_ENABLED` with an S3 bucket for the workflow export. It helps users recover a deleted workflow, it does not replace database backups.
4. Run the drill once and record the result here.
5. Enable leaked password protection in Supabase Auth, Password security.
