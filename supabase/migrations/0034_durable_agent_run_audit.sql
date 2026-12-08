-- Durable metadata-only audit trail for AI Agent Playground runs and tool calls.
-- Prompts, model reasoning, tool arguments, tool results, and API keys are not stored.
create table if not exists public.agent_runs (
  id text primary key,
  org_id text not null references public.organizations(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  project_id text references public.projects(id) on delete set null,
  provider text not null check (provider in ('openai', 'anthropic', 'local')),
  model text not null,
  status text not null default 'running' check (status in ('running', 'completed', 'failed')),
  tool_count integer not null default 0 check (tool_count between 0 and 20),
  enabled_tool_count integer not null default 0 check (enabled_tool_count between 0 and 60),
  prompt_tokens integer not null default 0 check (prompt_tokens >= 0),
  completion_tokens integer not null default 0 check (completion_tokens >= 0),
  total_tokens integer not null default 0 check (total_tokens >= 0),
  error_code text,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists idx_agent_runs_org_created
  on public.agent_runs (org_id, created_at desc);
create index if not exists idx_agent_runs_user_created
  on public.agent_runs (user_id, created_at desc);
create index if not exists idx_agent_runs_project_created
  on public.agent_runs (project_id, created_at desc)
  where project_id is not null;

create table if not exists public.agent_tool_actions (
  id uuid primary key default gen_random_uuid(),
  run_id text not null references public.agent_runs(id) on delete cascade,
  org_id text not null references public.organizations(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  tool_name text not null,
  integration_id text not null,
  operation text not null,
  status text not null default 'running' check (status in ('running', 'succeeded', 'failed')),
  duration_ms integer check (duration_ms is null or duration_ms >= 0),
  error_code text,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists idx_agent_tool_actions_run_created
  on public.agent_tool_actions (run_id, created_at asc);
create index if not exists idx_agent_tool_actions_org_created
  on public.agent_tool_actions (org_id, created_at desc);

alter table public.agent_runs enable row level security;
alter table public.agent_tool_actions enable row level security;
-- Reads and writes are performed by authenticated API handlers using the
-- service-role client after checking the live organization membership.
-- No direct Data API access is granted to browser roles.
revoke all on public.agent_runs from anon, authenticated;
revoke all on public.agent_tool_actions from anon, authenticated;
grant all on public.agent_runs to service_role;
grant all on public.agent_tool_actions to service_role;

comment on table public.agent_runs is 'Metadata-only durable audit records for agent runs; never stores prompts, outputs, tool payloads, or provider keys.';
comment on table public.agent_tool_actions is 'Metadata-only lifecycle records for each agent tool attempt; no arguments or returned data are stored.';
