-- Durable workflow test history. Test runs reference real execution rows; no simulated outputs.
create table if not exists public.workflow_test_runs (
  id uuid primary key default gen_random_uuid(),
  workflow_id text not null references public.workflows(id) on delete cascade,
  project_id text not null references public.projects(id) on delete cascade,
  execution_id text not null unique references public.executions(id) on delete cascade,
  created_by uuid not null,
  input_payload jsonb not null default '{}'::jsonb,
  assertions jsonb not null default '[]'::jsonb,
  status text not null default 'pending' check (status in ('pending','passed','failed','execution_failed')),
  assertion_results jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  completed_at timestamptz,
  constraint workflow_test_runs_payload_size check (pg_column_size(input_payload) <= 524288),
  constraint workflow_test_runs_assertions_size check (pg_column_size(assertions) <= 65536)
);
create index if not exists workflow_test_runs_workflow_created_idx
  on public.workflow_test_runs(workflow_id, created_at desc);
alter table public.workflow_test_runs enable row level security;
revoke all on public.workflow_test_runs from anon, authenticated;
comment on table public.workflow_test_runs is 'Durable test definitions and outcomes linked to actual workflow executions.';
