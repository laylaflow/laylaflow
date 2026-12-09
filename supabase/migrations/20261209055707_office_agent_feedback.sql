-- Outcome feedback for Virtual Office AI Employees.
--
-- Facts about how an agent's work was received, so quality can be measured: a reviewer approved, edited or rejected
-- the run an agent worked on, or a person gave a result a thumbs up or down. Whether a step finished or failed is read
-- from office_run_steps, not copied here. Service role only: the app reads and writes this through the server.
--
-- Also lets an owner pause an agent. A paused agent's desk steps stop with a clear message until it is resumed.
--
-- Rollback:
--   alter table public.office_agent_limits drop column if exists paused_at, drop column if exists paused_by, drop column if exists paused_reason;
--   drop table if exists public.office_agent_feedback;

create table if not exists public.office_agent_feedback (
  id uuid primary key default gen_random_uuid(),
  org_id text not null references public.organizations(id) on delete cascade,
  agent_id text not null references public.virtual_office_agents(id) on delete cascade,
  run_id text not null references public.virtual_office_runs(id) on delete cascade,
  step_id text not null references public.office_run_steps(id) on delete cascade,
  kind text not null check (kind in ('approved', 'edited', 'rejected', 'thumb_up', 'thumb_down')),
  reason text not null default '' check (length(reason) <= 300),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);

-- One signal of each kind per person per step, so a repeated click or a retried request counts once.
create unique index if not exists office_agent_feedback_once_idx
  on public.office_agent_feedback (step_id, kind, coalesce(created_by, '00000000-0000-0000-0000-000000000000'::uuid));
create index if not exists office_agent_feedback_agent_idx on public.office_agent_feedback (agent_id, created_at desc);
create index if not exists office_agent_feedback_org_idx on public.office_agent_feedback (org_id, created_at desc);

alter table public.office_agent_feedback enable row level security;
revoke all on public.office_agent_feedback from public, anon, authenticated;
grant select, insert, update, delete on public.office_agent_feedback to service_role;

alter table public.office_agent_limits
  add column if not exists paused_at timestamptz,
  add column if not exists paused_by uuid,
  add column if not exists paused_reason text check (paused_reason is null or length(paused_reason) <= 300);
