-- Reusable organization-scoped procedures for the existing canvas AI Agent.
-- Skill text is guidance only: execution still uses the agent's existing model,
-- tool, approval, and organization policies.
create table if not exists public.agent_skills (
  id uuid primary key default gen_random_uuid(),
  org_id text not null references public.organizations(id) on delete cascade,
  created_by uuid references auth.users(id) on delete set null,
  name text not null check (char_length(name) between 1 and 100),
  description text not null default '' check (char_length(description) <= 500),
  instructions text not null check (char_length(instructions) between 1 and 6000),
  version integer not null default 1 check (version between 1 and 1000000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint agent_skills_payload_size check (pg_column_size(instructions) <= 24576)
);
create unique index if not exists agent_skills_org_name_idx
  on public.agent_skills (org_id, lower(name));
create index if not exists agent_skills_org_updated_idx
  on public.agent_skills (org_id, updated_at desc);
alter table public.agent_skills enable row level security;
revoke all on table public.agent_skills from public, anon, authenticated;
grant select, insert, update, delete on table public.agent_skills to service_role;
comment on table public.agent_skills is
  'Reusable, organization-scoped procedures selected by canvas AI Agent nodes. Skill instructions never grant tool permissions.';
