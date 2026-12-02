-- 0204_office_run_data_sealing.sql
-- Office run data can now be sealed at rest (AES-256-GCM, DATA_ENCRYPTION_KEY), the same way canvas executions are.
-- A sealed value is stored as a JSON string, so the shape rules below accept an object (plain, as before) or a
-- string (sealed). Sealed text is about twice the size of the data it protects, hence the larger string limit.
-- Old plain rows keep working; new rows are sealed once the key is set. Additive and idempotent.

alter table public.virtual_office_runs drop constraint if exists virtual_office_runs_context_check;
alter table public.virtual_office_runs add constraint virtual_office_runs_context_check
  check (
    (jsonb_typeof(context) = 'object' and pg_column_size(context) <= 262144)
    or (jsonb_typeof(context) = 'string' and pg_column_size(context) <= 786432)
  );

alter table public.virtual_office_runs drop constraint if exists virtual_office_runs_job_check;
alter table public.virtual_office_runs add constraint virtual_office_runs_job_check
  check (
    job is null
    or (jsonb_typeof(job) = 'object' and pg_column_size(job) <= 262144)
    or (jsonb_typeof(job) = 'string' and pg_column_size(job) <= 786432)
  );

-- The agent history screen finds a seated agent's steps by agent. That id used to be read out of the step output,
-- which cannot be searched once the output is sealed, so it gets its own plain column.
alter table public.office_run_steps add column if not exists agent_id text;

update public.office_run_steps
set agent_id = output->>'agentId'
where agent_id is null
  and jsonb_typeof(output) = 'object'
  and output ? 'agentId';

create index if not exists office_run_steps_agent_idx
  on public.office_run_steps (org_id, agent_id, started_at desc)
  where agent_id is not null;

-- Retention sweep: find finished runs by age.
create index if not exists virtual_office_runs_finished_updated_idx
  on public.virtual_office_runs (updated_at)
  where status in ('completed', 'rejected', 'failed');
