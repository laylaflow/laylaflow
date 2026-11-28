-- 0183_business_systems.sql
-- Business Automation OS — system-level canvas with department workspaces.
--
-- Closes the audit's P4 "Business Automation OS" gap: instead of showing
-- only individual workflows, introduce a system-level canvas that
-- connects workflows, AI agents, forms, data stores, and credentials
-- into a visual business system organized by department.
--
-- What this migration buys:
--   1. business_systems: a system-level canvas per org. Each system
--      has a name, description, a department label, and a JSON
--      canvas that maps the relationships between its components
--      (workflows, agents, forms, data stores, credentials).
--   2. business_system_components: one row per component (workflow,
--      agent role, data store, form, credential, webhook) that
--      belongs to a business system. Each component has a type,
--      a reference to the underlying resource, an optional position
--      on the system canvas, and metadata (ownership, estimated hours
--      saved, cost of automation, health status).
--   3. RLS with is_org_member; service-role only for writes.
--   4. Unique (system_id, component_type, component_ref) — a
--      component can only appear once per system.
--
-- Strictly additive: two new tables, their indexes, RLS, and triggers.

create table if not exists public.business_systems (
  id text primary key default ('bsys-' || replace(gen_random_uuid()::text, '-', '')),
  org_id text not null references public.organizations(id) on delete cascade,
  name text not null check (length(btrim(name)) between 1 and 200),
  description text not null default '' check (length(description) <= 5000),
  department text not null default 'General' check (length(department) between 1 and 100),
  -- Canvas JSON: { nodes: [...], edges: [...] } — positions of
  -- components on the system canvas. Not a workflow definition; just
  -- a visual layout of how the business system's components connect.
  canvas jsonb not null default '{"nodes":[],"edges":[]}'::jsonb,
  status text not null default 'active' check (status in ('active', 'archived')),
  -- Estimated hours saved per month (user-entered, for ROI tracking).
  estimated_hours_saved numeric not null default 0 check (estimated_hours_saved >= 0),
  -- Monthly cost of running this automation (user-entered).
  monthly_cost numeric not null default 0 check (monthly_cost >= 0),
  created_by uuid references public.auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, name)
);

create table if not exists public.business_system_components (
  id text primary key default ('bcomp-' || replace(gen_random_uuid()::text, '-', '')),
  system_id text not null references public.business_systems(id) on delete cascade,
  org_id text not null references public.organizations(id) on delete cascade,
  -- The type of component: 'workflow' | 'agent_role' | 'data_store' |
  -- 'credential' | 'webhook' | 'form' | 'knowledge_base' | 'note'.
  component_type text not null check (component_type in (
    'workflow', 'agent_role', 'data_store', 'credential', 'webhook',
    'form', 'knowledge_base', 'note'
  )),
  -- The id of the underlying resource (e.g. workflow id, agent role id).
  -- For 'note' components, this is a unique note id.
  component_ref text not null check (length(component_ref) between 1 and 200),
  -- Display label for the component on the system canvas.
  label text not null default '' check (length(label) <= 200),
  -- Position on the system canvas (x, y in pixels).
  position_x integer not null default 0,
  position_y integer not null default 0,
  -- Optional metadata for the component.
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (system_id, component_type, component_ref)
);

create index if not exists idx_business_systems_org on public.business_systems (org_id, status);
create index if not exists idx_business_system_components_system on public.business_system_components (system_id);
create index if not exists idx_business_system_components_org on public.business_system_components (org_id);

drop trigger if exists trg_business_systems_updated_at on public.business_systems;
create trigger trg_business_systems_updated_at
  before update on public.business_systems
  for each row execute function public.set_updated_at();

drop trigger if exists trg_business_system_components_updated_at on public.business_system_components;
create trigger trg_business_system_components_updated_at
  before update on public.business_system_components
  for each row execute function public.set_updated_at();

alter table public.business_systems enable row level security;
alter table public.business_system_components enable row level security;

create policy business_systems_member on public.business_systems
  for all using (is_org_member(org_id)) with check (is_org_member(org_id));

create policy business_system_components_member on public.business_system_components
  for all using (is_org_member(org_id)) with check (is_org_member(org_id));

revoke all on public.business_systems from public, anon, authenticated;
revoke all on public.business_system_components from public, anon, authenticated;
grant all on public.business_systems to service_role;
grant all on public.business_system_components to service_role;

comment on table public.business_systems is 'System-level canvas connecting workflows, agents, forms, data stores and credentials into a visual business system organized by department.';
comment on table public.business_system_components is 'Components (workflows, agents, data stores, etc.) placed on a business system canvas.';
