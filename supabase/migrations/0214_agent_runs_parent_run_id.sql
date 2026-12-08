-- 0214_agent_runs_parent_run_id.sql
--
-- The agent run audit service records which run delegated to a child run
-- (agent_runs.parent_run_id) and reads it back, but no migration ever added
-- the column, so every agent run failed with PGRST204. Nullable: root runs
-- have no parent.

alter table public.agent_runs add column if not exists parent_run_id text;

create index if not exists idx_agent_runs_parent
  on public.agent_runs (parent_run_id)
  where parent_run_id is not null;
