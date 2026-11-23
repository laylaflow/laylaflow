-- 0130_office_agent_roles.sql
-- Office Agent Roles — specialized sub-agents with a per-tool
-- permission matrix (autonomous / ask / forbidden).
--
-- Closes the blueprint's "Part 1: Role-Based Desks" and "Part 3: The
-- Permission Matrix" — the killer feature that lets a non-technical
-- founder "hire" a specialized agent (Inbox Triage, Lead Researcher,
-- Content Repurposer), give it a rulebook (Knowledge Base), and tell
-- it "Don't send anything without showing me first."
--
-- What this migration buys:
--   1. office_agent_roles: one row per specialized agent role in an
--      org. Fields: name, avatar, role_type (a label like 'triage',
--      'researcher', 'content'), system_prompt_template (the master
--      prompt with {{placeholders}}), knowledge_base_ids (array of
--      KB document ids the role can search), tool_permissions (jsonb:
--      a map of tool_key → permission_level where permission_level
--      is 'autonomous' | 'require_approval' | 'forbidden'),
--      escalation_rules (jsonb: notify_via, timeout_hours, on_timeout),
--      status ('active' | 'disabled'), created_by, timestamps.
--   2. The permission matrix is stored as a jsonb column because the
--      set of tools varies by org (depends on which integrations are
--      connected); a fixed schema would not scale. The service layer
--      validates the jsonb against a zod schema at write time.
--   3. RLS with the is_org_member boundary; service-role only for
--      writes; any authenticated member can read active roles in
--      their org.
--   4. Unique (org_id, name) — a role name is unique per org.
--
-- Strictly additive: one new table, its indexes, its RLS policy, and
-- its updated_at trigger. No existing table, column or row is touched.

create table if not exists public.office_agent_roles (
  id text primary key default ('role-' || replace(gen_random_uuid()::text, '-', '')),
  org_id text not null references public.organizations(id) on delete cascade,
  name text not null check (length(btrim(name)) between 1 and 120),
  -- A short label for the role type (e.g. 'triage', 'researcher',
  -- 'content', 'support', 'ops'). Not a check-constrained enum because
  -- users can create custom role types.
  role_type text not null default 'custom' check (length(role_type) between 1 and 60),
  -- Avatar emoji or image URL (the UI renders this on the agent desk
  -- card). Bounded to 200 chars (short enough for an emoji + a short
  -- URL).
  avatar text not null default '' check (length(avatar) <= 200),
  -- The master system prompt template. Supports {{placeholders}}:
  --   {{agent_name}} → the role's name
  --   {{agent_role}} → the role_type label
  --   {{workspace_name}} → the org's name
  --   {{injected_kb_context}} → the concatenated KB chunks
  --   {{autonomous_tools_list}} → comma-separated list of autonomous tools
  --   {{approval_tools_list}} → comma-separated list of approval-required tools
  --   {{forbidden_tools_list}} → comma-separated list of forbidden tools
  system_prompt_template text not null default '' check (length(system_prompt_template) <= 10_000),
  -- Knowledge base document ids the role can search. Array of text.
  knowledge_base_ids text[] not null default '{}' check (cardinality(knowledge_base_ids) <= 50),
  -- The permission matrix: a JSON object whose keys are tool keys
  -- (e.g. 'gmail.read', 'gmail.send', 'stripe.refund') and whose
  -- values are 'autonomous', 'require_approval', or 'forbidden'.
  -- Validated by the service layer's zod schema at write time.
  tool_permissions jsonb not null default '{}'::jsonb,
  -- Escalation rules: when an agent is blocked or times out.
  escalation_rules jsonb not null default '{}'::jsonb,
  status text not null default 'active' check (status in ('active', 'disabled')),
  created_by uuid references public.auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, name)
);

create index if not exists idx_office_agent_roles_org
  on public.office_agent_roles (org_id, status);

alter table public.office_agent_roles enable row level security;
create policy office_agent_roles_member on public.office_agent_roles
  for all
  using (is_org_member(org_id))
  with check (is_org_member(org_id));

drop trigger if exists trg_office_agent_roles_updated_at on public.office_agent_roles;
create trigger trg_office_agent_roles_updated_at
  before update on public.office_agent_roles
  for each row execute function public.set_updated_at();

revoke all on public.office_agent_roles from public, anon, authenticated;
grant all on public.office_agent_roles to service_role;

comment on table public.office_agent_roles is 'Specialized agent roles with a per-tool permission matrix (autonomous/require_approval/forbidden). The killer feature for non-technical founders.';
