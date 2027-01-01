-- Virtual Office tasks: work assigned to AI employees with an owner, deadline, acceptance criteria, status,
-- artifacts, escalation and a link to the real run that executed it. Every change is recorded in
-- virtual_office_task_events. Service-role only: the app reads and writes through the server.
--
-- Rollback: drop table if exists public.virtual_office_task_events; drop table if exists public.virtual_office_tasks;
-- (nothing else depends on them).

create table if not exists public.virtual_office_tasks (
  id text primary key default ('vtask-' || replace(gen_random_uuid()::text, '-', '')),
  org_id text not null references public.organizations(id) on delete cascade,
  title text not null check (length(btrim(title)) between 1 and 200),
  description text not null default '' check (length(description) <= 4000),
  acceptance_criteria text not null default '' check (length(acceptance_criteria) <= 4000),
  priority text not null default 'normal' check (priority in ('low', 'normal', 'high', 'urgent')),
  status text not null default 'todo' check (status in ('todo', 'accepted', 'in_progress', 'blocked', 'awaiting_approval', 'completed', 'failed', 'cancelled')),
  assignee_agent_id text references public.virtual_office_agents(id) on delete set null,
  owner_user_id uuid references auth.users(id) on delete set null,
  due_at timestamptz,
  blocked_reason text not null default '' check (length(blocked_reason) <= 2000),
  escalated_at timestamptz,
  escalation_reason text not null default '' check (length(escalation_reason) <= 2000),
  run_id text references public.virtual_office_runs(id) on delete set null,
  result_summary text not null default '' check (length(result_summary) <= 8000),
  artifacts jsonb not null default '[]'::jsonb check (jsonb_typeof(artifacts) = 'array' and jsonb_array_length(artifacts) <= 20),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  completed_at timestamptz
);

create index if not exists virtual_office_tasks_org_status_idx on public.virtual_office_tasks (org_id, status, created_at desc);
create index if not exists virtual_office_tasks_assignee_idx on public.virtual_office_tasks (org_id, assignee_agent_id) where assignee_agent_id is not null;
create index if not exists virtual_office_tasks_run_idx on public.virtual_office_tasks (run_id) where run_id is not null;

create table if not exists public.virtual_office_task_events (
  id text primary key default ('vtev-' || replace(gen_random_uuid()::text, '-', '')),
  org_id text not null references public.organizations(id) on delete cascade,
  task_id text not null references public.virtual_office_tasks(id) on delete cascade,
  kind text not null check (length(kind) between 1 and 40),
  actor text not null default 'user' check (actor in ('user', 'system')),
  actor_user_id uuid references auth.users(id) on delete set null,
  from_status text,
  to_status text,
  detail text not null default '' check (length(detail) <= 2000),
  created_at timestamptz not null default now()
);
create index if not exists virtual_office_task_events_task_idx on public.virtual_office_task_events (task_id, created_at);

alter table public.virtual_office_tasks enable row level security;
alter table public.virtual_office_task_events enable row level security;
revoke all on public.virtual_office_tasks from anon, authenticated;
revoke all on public.virtual_office_task_events from anon, authenticated;
grant all on public.virtual_office_tasks to service_role;
grant all on public.virtual_office_task_events to service_role;
