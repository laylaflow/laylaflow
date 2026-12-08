-- 0217_office_agent_tool_grants.sql
-- Which connected apps an AI Employee may use as tools, set by an owner or admin. An agent has no tool access
-- unless a row exists here. allow_proposals lets it ask for a write (a Commit-level action), which always stops
-- at human approval. Service-role only: the app reads and writes this through the server.

create table if not exists public.office_agent_tool_grants (
  agent_id text not null references public.virtual_office_agents(id) on delete cascade,
  org_id text not null references public.organizations(id) on delete cascade,
  credential_id text not null references public.credentials(id) on delete cascade,
  allow_proposals boolean not null default false,
  created_at timestamptz not null default now(),
  primary key (agent_id, credential_id)
);

create index if not exists office_agent_tool_grants_org_idx on public.office_agent_tool_grants (org_id);

alter table public.office_agent_tool_grants enable row level security;
revoke all on public.office_agent_tool_grants from anon, authenticated;
