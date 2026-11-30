-- Durable Office runs: a run is saved as 'queued' with the work to do, a worker
-- claims it, and a recovery sweep re-publishes or fails anything left behind.
-- The row is the source of truth; the queue job is only a nudge.
alter table public.virtual_office_runs drop constraint if exists virtual_office_runs_status_check;
alter table public.virtual_office_runs add constraint virtual_office_runs_status_check
  check (status in ('queued', 'running', 'waiting_approval', 'completed', 'rejected', 'failed'));

alter table public.virtual_office_runs
  add column if not exists job jsonb,
  add column if not exists claimed_by text,
  add column if not exists heartbeat_at timestamptz,
  add column if not exists attempts integer not null default 0;

alter table public.virtual_office_runs drop constraint if exists virtual_office_runs_job_check;
alter table public.virtual_office_runs add constraint virtual_office_runs_job_check
  check (job is null or (jsonb_typeof(job) = 'object' and pg_column_size(job) <= 262144));

create index if not exists virtual_office_runs_inflight_idx
  on public.virtual_office_runs (status, heartbeat_at)
  where status in ('queued', 'running');
